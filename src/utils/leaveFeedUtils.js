import { LEAVE_PART, LEAVE_PART_LABEL } from './leaveUtils';
import { stampName } from './paidLeaveFormUtils';

/**
 * トップ画面の「お知らせ」（docs/specs/paid-leave.md §15）。
 * get_paid_leave_feed の出来事（1 日 1 行）を、まとめて入れた・まとめて決めた申請ごとに 1 件にまとめて文にする。
 */

export const LEAVE_FEED_KIND = Object.freeze({
    REQUESTED: 'requested',
    APPROVED: 'approved',
    REJECTED: 'rejected',
    WITHDRAWN: 'withdrawn',
    CANCELLED: 'cancelled',
});

/** 出す日数（T4） */
export const LEAVE_FEED_DAYS = 30;
/** 初めに出す件数（T4） */
export const LEAVE_FEED_INITIAL_COUNT = 5;

const SEEN_KEY_PREFIX = 'leaveFeedSeenAt:';

/**
 * 1 件にまとめる（T2）。新しい順に返す。
 * - 許可・却下: 同じまとまり（group_id）・同じ種類なら、日ごとに別々に決めても 1 件。時刻は最後に決めた時刻
 * - 申請・取り下げ・取り消し: 同じまとまり・同じ種類・同じ取引の時刻で 1 件（一部の日だけの取り下げは、その日だけで 1 件）
 * - まとまりの無い申請は申請ごと
 * @param {Array<{ id: number, kind: string, occurred_at: string, request_id: number, group_id: string|null,
 *   worker_id: number, worker_name: string|null, leave_date: string, part: string, decided_by_name: string|null }>} rows
 */
export const groupLeaveFeed = (rows) => {
    const items = new Map();
    (rows || []).forEach(row => {
        const decision = row.kind === LEAVE_FEED_KIND.APPROVED || row.kind === LEAVE_FEED_KIND.REJECTED;
        const key = row.group_id && decision
            ? `${row.kind}|${row.group_id}`
            : `${row.kind}|${row.group_id || `r${row.request_id}`}|${Date.parse(row.occurred_at)}`;
        const item = items.get(key);
        if (item) {
            item.rows.push(row);
            if (Date.parse(row.occurred_at) > Date.parse(item.occurredAt)) item.occurredAt = row.occurred_at;
        } else {
            items.set(key, { key, kind: row.kind, occurredAt: row.occurred_at, rows: [row] });
        }
    });
    return [...items.values()].map(item => {
        const rows = [...item.rows].sort((a, b) => (a.leave_date < b.leave_date ? -1 : a.leave_date > b.leave_date ? 1 : 0));
        const first = rows[0];
        // 決めた人は、最後に決めた日の人
        const latest = item.rows.reduce((a, b) => (Date.parse(b.occurred_at) > Date.parse(a.occurred_at) ? b : a));
        return {
            key: item.key,
            kind: item.kind,
            occurredAt: item.occurredAt,
            workerName: first.worker_name || '',
            from: first.leave_date,
            to: rows[rows.length - 1].leave_date,
            part: rows.length === 1 ? first.part : LEAVE_PART.FULL,
            deciderName: latest.decided_by_name || null,
            eventIds: item.rows.map(r => r.id),
        };
    }).sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || (a.from < b.from ? -1 : 1));
};

const monthDay = (ymd) => {
    const [, m, d] = String(ymd).split('-').map(Number);
    return `${m}月${d}日`;
};

/** 「12月24日」「12月24日〜12月26日」「12月24日（午前）」（T2） */
export const leaveFeedDates = (item) => {
    if (item.from !== item.to) return `${monthDay(item.from)}〜${monthDay(item.to)}`;
    const half = item.part === LEAVE_PART.AM || item.part === LEAVE_PART.PM ? `（${LEAVE_PART_LABEL[item.part]}）` : '';
    return `${monthDay(item.from)}${half}`;
};

/** 許可・却下に添える決めた人（名字。社員でない事務所の担当者が決めたときは「事務所」）。ほかは null（T6） */
export const leaveFeedDecider = (item) => {
    if (item.kind !== LEAVE_FEED_KIND.APPROVED && item.kind !== LEAVE_FEED_KIND.REJECTED) return null;
    return stampName(item.deciderName) || '事務所';
};

/** 本文（T1） */
export const leaveFeedMessage = (item) => {
    const name = item.workerName || '（名前なし）';
    const when = leaveFeedDates(item);
    switch (item.kind) {
        case LEAVE_FEED_KIND.REQUESTED: return `${name}が${when}の有給申請をしました`;
        case LEAVE_FEED_KIND.APPROVED: return `${name}の${when}の有給申請は許可されました`;
        case LEAVE_FEED_KIND.REJECTED: return `${name}の${when}の有給申請は却下されました`;
        case LEAVE_FEED_KIND.WITHDRAWN: return `${name}が${when}の有給申請を取り下げました`;
        case LEAVE_FEED_KIND.CANCELLED: return `${name}の${when}の有給申請は取り消されました`;
        default: return `${name}の${when}の有給申請`;
    }
};

/** 出来事の日時「12/18 14:05」（日本時間。T4） */
export const formatLeaveFeedTime = (iso) => {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return '';
    const jst = new Date(t + 9 * 3600000);
    const p = (n) => String(n).padStart(2, '0');
    return `${jst.getUTCMonth() + 1}/${jst.getUTCDate()} ${p(jst.getUTCHours())}:${p(jst.getUTCMinutes())}`;
};

/**
 * 前回トップ画面で見た、最も新しい出来事の時刻（ISO。DB の時計）。無ければ null（初めて使う端末）。
 * @param {string|number|null} userKey ログインしている人ごとに分ける
 */
export const readLeaveFeedSeenAt = (userKey, storage = globalThis.localStorage) => {
    if (!userKey || !storage) return null;
    try {
        const saved = storage.getItem(`${SEEN_KEY_PREFIX}${userKey}`);
        return saved && !Number.isNaN(Date.parse(saved)) ? saved : null;
    } catch {
        return null;
    }
};

export const writeLeaveFeedSeenAt = (userKey, seenAt, storage = globalThis.localStorage) => {
    if (!userKey || !seenAt || !storage) return;
    try {
        storage.setItem(`${SEEN_KEY_PREFIX}${userKey}`, new Date(seenAt).toISOString());
    } catch {
        // 保存できない端末では「新」が残るだけ
    }
};

/**
 * 「新」を付けるか（T5）。前回見た時刻より後の出来事。初めて使う端末（seenAt が null）では付けない。
 */
export const isNewLeaveFeedItem = (item, seenAt) =>
    !!seenAt && Date.parse(item.occurredAt) > Date.parse(seenAt);

/** 見たことにする時刻: 出来事のうち最も新しい時刻（無ければ null） */
export const latestLeaveFeedAt = (items) => (items || []).reduce((latest, item) => {
    const t = Date.parse(item.occurredAt);
    if (Number.isNaN(t)) return latest;
    return latest === null || t > Date.parse(latest) ? item.occurredAt : latest;
}, null);
