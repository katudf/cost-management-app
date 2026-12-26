import { supabase } from '../../lib/supabase';
import { fetchSystemSettings, updateSystemSettings } from '../../hooks/useSystemSettings';
import { errorReason } from '../../utils/errorMessage';

/**
 * LINE WORKS Bot 通知を送信する。
 * 認証情報は Edge Functions の Secrets に保持しているため、必ず Function 経由で呼び出す。
 *
 * @param {string} message 送信するテキスト（1000文字以内）
 * @param {number[]} [workerIds] 宛先の作業員ID。省略時は在籍中の作業員全員。
 * @returns {Promise<{sentCount:number, failedCount:number, failed:{name:string,error:string}[]}>}
 */
export async function sendLineWorksNotification(message, workerIds) {
    const { data, error } = await supabase.functions.invoke('lineworks-notify', {
        body: { message, workerIds },
    });

    if (error) {
        // Edge Function が返した JSON のエラーメッセージを優先して拾う
        let detail = '';
        try {
            detail = (await error.context?.json())?.error ?? '';
        } catch {
            detail = '';
        }
        if (detail) throw new Error(detail);
        throw new Error(errorReason(error, '通知の送信に失敗しました。'), { cause: error });
    }
    if (data?.error) throw new Error(data.error);

    return data;
}

/** LINE WORKS 通知の有効/無効を取得する。 */
export async function fetchLineWorksEnabled() {
    const data = await fetchSystemSettings('lineworks_enabled');
    return data?.lineworks_enabled ?? false;
}

/** LINE WORKS 通知の有効/無効を保存する。system_settings は id=1 の固定行。 */
export async function saveLineWorksEnabled(enabled) {
    await updateSystemSettings({ lineworks_enabled: enabled });
}

/**
 * 作業員の LINE WORKS ユーザーID一覧を取得する（在籍中のみ）。
 * auth_user_id は、同じログインに紐づく担当者の宛先を表示するのに使う（担当者側の ID が空なら作業員側を使う）。
 */
export async function fetchWorkerLineWorksIds() {
    const { data, error } = await supabase
        .from('Workers')
        .select('id, name, lineworks_user_id, display_order, auth_user_id')
        .is('resignation_date', null)
        .order('display_order', { ascending: true });

    if (error) throw error;
    return data ?? [];
}

/** 作業員1名の LINE WORKS ユーザーIDを保存する。空文字は未設定(null)として扱う。 */
export async function saveWorkerLineWorksId(workerId, lineworksUserId) {
    const value = lineworksUserId?.trim() ? lineworksUserId.trim() : null;
    const { error } = await supabase
        .from('Workers')
        .update({ lineworks_user_id: value })
        .eq('id', workerId);

    if (error) throw error;
}

// ---------------------------------------------------------
// 承認の通知（設計: docs/specs/lineworks-approval-notifications.md）
// 通知は DB のトリガーが notification_outbox に積み、Edge Function lineworks-dispatch が送る。
// 画面からは設定の読み書きと、送れなかった通知の確認だけをする。
// ---------------------------------------------------------

/** 承認の通知の種類ごとの ON/OFF の列（system_settings） */
export const APPROVAL_NOTIFY_KEYS = [
    'lineworks_notify_approval_pending',
    'lineworks_notify_approval_result',
    'lineworks_notify_estimate_request',
    'lineworks_notify_estimate_result',
    // 資格の期限（月 1 回。docs/roadmap.md P1-9、20261210090000_cert_expiry_lineworks_digest.sql）
    'lineworks_notify_cert_expiry',
];

const URL_COLUMNS = ['lineworks_worker_app_url', 'lineworks_admin_app_url'];

/**
 * 承認の通知の設定（種類ごとの ON/OFF と本文に入れる URL）を取得する。
 * 資格の期限の列はマイグレーション 20261210090000 で足した。画面が先に本番に出て列がまだ無い（42703）ときは、
 * その列を除いて取り直す（設定画面のほかの通知は使えるようにするため）。
 */
export async function fetchApprovalNotifySettings() {
    try {
        return (await fetchSystemSettings([...APPROVAL_NOTIFY_KEYS, ...URL_COLUMNS].join(', '))) ?? {};
    } catch (e) {
        if (e?.code !== '42703') throw e;
        const columns = APPROVAL_NOTIFY_KEYS.filter(k => k !== 'lineworks_notify_cert_expiry');
        return (await fetchSystemSettings([...columns, ...URL_COLUMNS].join(', '))) ?? {};
    }
}

/**
 * 承認の通知の設定を保存する。渡した列だけを更新する。
 * system_settings を書けるのは管理者だけ。RLS で 0 行になってもエラーにならないので、更新できた行で確かめる。
 */
export async function saveApprovalNotifySettings(patch) {
    const { data, error } = await supabase
        .from('system_settings')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', 1)
        .select('id');

    if (error) throw error;
    if (!data?.length) throw new Error('この設定は管理者だけが変更できます。');
}

/** 担当者（事務・管理者）の LINE WORKS ID 一覧。システム管理者は画面に出さない。 */
export async function fetchStaffLineWorksIds() {
    const { data, error } = await supabase
        .from('office_staff')
        .select('id, name, role, auth_user_id, lineworks_user_id')
        .neq('role', 'system_admin')
        .order('id', { ascending: true });

    if (error) throw error;
    return data ?? [];
}

/**
 * 担当者1名の LINE WORKS ID を保存する。空文字は未設定(null)として扱う。
 * office_staff を書けるのは管理者と本人の行だけ。RLS で 0 行になってもエラーにならないので、更新できた行で確かめる。
 */
export async function saveStaffLineWorksId(staffId, lineworksUserId) {
    const value = lineworksUserId?.trim() ? lineworksUserId.trim() : null;
    const { data, error } = await supabase
        .from('office_staff')
        .update({ lineworks_user_id: value })
        .eq('id', staffId)
        .select('id');

    if (error) throw error;
    if (!data?.length) throw new Error('ほかの担当者の ID は管理者だけが変更できます。');
}

/** 送れなかった承認の通知（失敗・宛先なし）を新しい順に取得する。 */
export async function fetchRecentNotificationProblems(limit = 20) {
    const { data, error } = await supabase
        .from('notification_outbox')
        .select('id, kind, recipient_type, recipient_id, status, attempts, last_error, created_at')
        .in('status', ['failed', 'no_recipient'])
        .order('id', { ascending: false })
        .limit(limit);

    if (error) throw error;
    return data ?? [];
}
