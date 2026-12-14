import { supabase } from '../lib/supabase';

/**
 * 有給管理のデータアクセス（docs/specs/paid-leave.md §4.6）。
 * 表への書き込みは RPC だけ（RLS で直接は書けない）。トースト通知は呼び出し側の責務。
 */

/** 付与の記録（確定・外したの両方）。事務・管理者は全員、本人は自分の分 */
export async function fetchPaidLeaveGrants() {
    const { data, error } = await supabase
        .from('paid_leave_grants')
        .select('id, worker_id, grant_date, expires_on, days, source, status, basis, pre_system_taken_days, note, created_at')
        .order('grant_date', { ascending: true });
    if (error) throw error;
    return data || [];
}

/** 手での修正の履歴 */
export async function fetchPaidLeaveAdjustments() {
    const { data, error } = await supabase
        .from('paid_leave_adjustments')
        .select('id, grant_id, delta_days, reason, created_at')
        .order('created_at', { ascending: true });
    if (error) throw error;
    return data || [];
}

/** 付与分ごとの残日数（workerId を省くと、事務・管理者は全員・本人は自分） */
export async function fetchPaidLeaveBalances(workerId = null, on = null) {
    const { data, error } = await supabase.rpc('get_paid_leave_balances', { p_worker_id: workerId, p_on: on });
    if (error) throw error;
    return data || [];
}

/** 年 5 日の取得義務の対象（事務・管理者だけ） */
export async function fetchPaidLeaveObligations(on = null) {
    const { data, error } = await supabase.rpc('get_paid_leave_obligations', { p_on: on });
    if (error) throw error;
    return data || [];
}

/**
 * 付与を記録する（付与の案の確定・外す・手で追加・移行）。
 * @param {{ workerId: number, grantDate: string, days: number, source: 'auto'|'manual'|'migration', status?: 'confirmed'|'excluded',
 *           basis?: object|null, note?: string|null, expiresOn?: string|null, preSystemTakenDays?: number }} grant
 */
export async function savePaidLeaveGrant(grant) {
    const { data, error } = await supabase.rpc('save_paid_leave_grant', {
        p_worker_id: grant.workerId,
        p_grant_date: grant.grantDate,
        p_days: grant.days,
        p_source: grant.source,
        p_status: grant.status || 'confirmed',
        p_basis: grant.basis ?? null,
        p_note: grant.note ?? null,
        p_expires_on: grant.expiresOn || null,
        p_pre_system_taken_days: grant.preSystemTakenDays || 0,
    });
    if (error) throw error;
    return data;
}

/** 手での修正（増減と理由） */
export async function addPaidLeaveAdjustment(grantId, deltaDays, reason) {
    const { data, error } = await supabase.rpc('add_paid_leave_adjustment', {
        p_grant_id: grantId, p_delta: deltaDays, p_reason: reason,
    });
    if (error) throw error;
    return data;
}

/** 配置表の「現場なし」の有給の日数（移行の案） */
export async function countAssignmentPaidLeaveDays(workerId, from, to) {
    const { data, error } = await supabase.rpc('count_assignment_paid_leave_days', {
        p_worker_id: workerId, p_from: from, p_to: to,
    });
    if (error) throw error;
    return Number(data) || 0;
}
