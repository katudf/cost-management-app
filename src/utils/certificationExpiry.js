// 資格の期限アラート（ロードマップ P1-9）
//
// 作業員の資格（WorkerCertifications）のうち、有効期限が切れたもの・期限が近いものを拾う。
// 管理者画面のトップページのバッジと、LINE WORKS の月 1 回の通知（DB 関数 _enqueue_cert_expiry_digest）で
// 同じ決まりを使う。決まりを変えるときは両方を直すこと。
//
// - 「期限が近い」は、日本時間の今日から CERT_EXPIRY_WARNING_DAYS 日後まで（当日を含む）
// - 「期限切れ」は、有効期限が日本時間の今日より前
// - 退職済みの作業員（isResigned）、協力業者の作業員（subcontractor_id あり）、名前が空の作業員は除く
// - 有効期限が空・日付として読めない資格は数えない

import { isResigned, todayInJapan } from './resignation';

/** 期限が近いとみなす日数（今日から何日後までか） */
export const CERT_EXPIRY_WARNING_DAYS = 60;

export const CERT_EXPIRY_STATUS = {
    EXPIRED: 'expired',
    SOON: 'soon',
};

const DAY_MS = 24 * 60 * 60 * 1000;

// 'YYYY-MM-DD'（'YYYY/MM/DD' や時刻付きも可）を UTC の 0 時のミリ秒にする。読めなければ null
const toUtcDay = (value) => {
    const m = String(value ?? '').trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const t = Date.UTC(y, mo - 1, d);
    const check = new Date(t);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    return t;
};

/**
 * 有効期限まで残り何日か（今日が期限日なら 0、切れていれば負）。読めなければ null。
 * @param {string|null|undefined} expiryDate
 * @param {Date} [now]
 */
export const daysUntilExpiry = (expiryDate, now = new Date()) => {
    const expiry = toUtcDay(expiryDate);
    if (expiry === null) return null;
    const today = toUtcDay(todayInJapan(now));
    return Math.round((expiry - today) / DAY_MS);
};

/**
 * 1 件の資格の状態。'expired' / 'soon' / null（対象外）。
 * @param {string|null|undefined} expiryDate
 * @param {{ now?: Date, days?: number }} [options]
 */
export const classifyCertExpiry = (expiryDate, { now = new Date(), days = CERT_EXPIRY_WARNING_DAYS } = {}) => {
    const left = daysUntilExpiry(expiryDate, now);
    if (left === null) return null;
    if (left < 0) return CERT_EXPIRY_STATUS.EXPIRED;
    if (left <= days) return CERT_EXPIRY_STATUS.SOON;
    return null;
};

/**
 * 期限切れ・期限が近い資格の一覧（有効期限の早い順）。
 * @param {Array<{id:number, name?:string, resignation_date?:string|null, subcontractor_id?:number|null,
 *   certifications?: Array<{id:number, name?:string, expiryDate?:string|null}>}>} workers
 *   useSupabaseData の workers（certifications 付き）
 * @param {{ now?: Date, days?: number }} [options]
 * @returns {Array<{ workerId:number, workerName:string, certId:number, certName:string,
 *   expiryDate:string, daysLeft:number, status:'expired'|'soon' }>}
 */
export const collectCertExpiryAlerts = (workers, { now = new Date(), days = CERT_EXPIRY_WARNING_DAYS } = {}) => {
    const alerts = [];
    for (const w of workers ?? []) {
        if (!w || w.subcontractor_id) continue;
        const workerName = String(w.name ?? '').trim();
        if (!workerName) continue;
        if (isResigned(w.resignation_date, now)) continue;
        for (const c of w.certifications ?? []) {
            const status = classifyCertExpiry(c?.expiryDate, { now, days });
            if (!status) continue;
            alerts.push({
                workerId: w.id,
                workerName,
                certId: c.id,
                certName: String(c.name ?? '').trim() || '（名称なし）',
                expiryDate: String(c.expiryDate).trim().slice(0, 10),
                daysLeft: daysUntilExpiry(c.expiryDate, now),
                status,
            });
        }
    }
    return alerts.sort((a, b) => a.daysLeft - b.daysLeft || String(a.workerName).localeCompare(String(b.workerName), 'ja'));
};

/**
 * collectCertExpiryAlerts の一覧から、期限切れ・期限が近いの件数を数える。
 * @param {ReturnType<typeof collectCertExpiryAlerts>} alerts
 * @returns {{ expired:number, soon:number, total:number }}
 */
export const summarizeCertExpiryAlerts = (alerts) => {
    const list = alerts ?? [];
    const expired = list.filter(a => a.status === CERT_EXPIRY_STATUS.EXPIRED).length;
    return { expired, soon: list.length - expired, total: list.length };
};

/**
 * 期限切れ・期限が近い資格の件数。
 * @returns {{ expired:number, soon:number, total:number }}
 */
export const countCertExpiryAlerts = (workers, options) =>
    summarizeCertExpiryAlerts(collectCertExpiryAlerts(workers, options));
