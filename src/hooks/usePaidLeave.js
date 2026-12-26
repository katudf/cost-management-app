import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { PAID_LEAVE_REQUEST_STATUS } from '../utils/constants';
import { buildPendingLeaveLookup } from '../utils/paidLeaveUtils';
import { readLeaveNoticeSeenAt, writeLeaveNoticeSeenAt, unseenLeaveResults, summarizeLeaveNotices, latestDecidedAt } from '../utils/leaveNoticeUtils';
import { groupLeaveFeed, readLeaveFeedSeenAt, writeLeaveFeedSeenAt, latestLeaveFeedAt, LEAVE_FEED_DAYS } from '../utils/leaveFeedUtils';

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

/** 手で追加した付与を、その修正ごと消す（引いていた有給は古い付与分から引き直す） */
export async function deletePaidLeaveGrant(grantId) {
    const { error } = await supabase.rpc('delete_paid_leave_grant', { p_grant_id: grantId });
    if (error) throw error;
}

/** 手での修正を 1 件消す */
export async function deletePaidLeaveAdjustment(adjustmentId) {
    const { error } = await supabase.rpc('delete_paid_leave_adjustment', { p_adjustment_id: adjustmentId });
    if (error) throw error;
}

/** 配置表の「現場なし」の有給の日数（移行の案） */
export async function countAssignmentPaidLeaveDays(workerId, from, to) {
    const { data, error } = await supabase.rpc('count_assignment_paid_leave_days', {
        p_worker_id: workerId, p_from: from, p_to: to,
    });
    if (error) throw error;
    return Number(data) || 0;
}

// ---------- 申請と承認（第 2 段階） ----------

const REQUEST_COLUMNS = 'id, worker_id, leave_date, part, days, source, status, current_step, assignment_id, '
    + 'insufficient_balance, reason, cancel_reason, requested_by_name, group_id, created_at, decided_at, cancelled_by, ended_by_removal, '
    + 'paid_leave_request_steps(step, approver_worker_id, decision, decided_by_worker_id, decided_at, comment)';

const sortSteps = (rows) => (rows || []).map(r => ({
    ...r,
    steps: (r.paid_leave_request_steps || []).slice().sort((a, b) => a.step - b.step),
}));

/** ログインしている人の社員 ID（社員でなければ null） */
export async function fetchMyEmployeeId() {
    const { data, error } = await supabase.rpc('current_employee_id');
    if (error) throw error;
    return data ?? null;
}

/**
 * 有給の申請（承認の流れつき）。RLS で、事務・管理者は全員、ほかは自分と自分が承認者の申請だけが返る。
 * 取得の上限（1000 行）を超えても管理簿などで抜けないよう、ページを分けて全件取る（並びは一意: 取得日・id）
 * @param {{ workerId?: number, from?: string, to?: string, statuses?: string[], groupId?: string, decidedAfter?: string }} [filter]
 */
export async function fetchPaidLeaveRequests(filter = {}) {
    const { data, error } = await fetchAllPages(() => {
        let query = supabase.from('paid_leave_requests').select(REQUEST_COLUMNS).order('leave_date', { ascending: false }).order('id', { ascending: false });
        if (filter.workerId) query = query.eq('worker_id', filter.workerId);
        if (filter.from) query = query.gte('leave_date', filter.from);
        if (filter.to) query = query.lte('leave_date', filter.to);
        if (filter.statuses?.length) query = query.in('status', filter.statuses);
        if (filter.groupId) query = query.eq('group_id', filter.groupId);
        if (filter.decidedAfter) query = query.gt('decided_at', filter.decidedAfter);
        return query;
    });
    if (error) throw error;
    return sortSteps(data);
}

/** 自分が決める承認待ち（事務・管理者には承認者なしの申請も。proxy = 代わりに決める） */
export async function fetchPaidLeaveApprovalQueue() {
    const { data, error } = await supabase.rpc('get_paid_leave_approval_queue');
    if (error) throw error;
    return data || [];
}

/**
 * すべての承認待ち（管理者・システム管理者だけ。自分の申請は除く。§16）。approver_name は今の段の承認者（いなければ null）
 */
export async function fetchPaidLeaveAdminQueue() {
    const { data, error } = await supabase.rpc('get_paid_leave_admin_queue');
    if (error) throw error;
    return data || [];
}

/** その日に使える残り（workerId を省くと自分） */
export async function fetchPaidLeaveAvailable(date, workerId = null) {
    const { data, error } = await supabase.rpc('get_paid_leave_available', { p_date: date, p_worker_id: workerId });
    if (error) throw error;
    return data === null ? null : Number(data);
}

/** 事前の申請（本人） */
export async function requestPaidLeave(date, part, reason) {
    const { data, error } = await supabase.rpc('request_paid_leave', { p_date: date, p_part: part, p_reason: reason || null });
    if (error) throw error;
    return data;
}

/**
 * 承認・却下（戻り値: 'pending'（次の段へ）/ 'approved' / 'rejected'）。
 * asAdmin: 管理者が承認者に代わって今の段を決める（§16）
 */
export async function decidePaidLeave(requestId, decision, comment, { asAdmin = false } = {}) {
    const { data, error } = await supabase.rpc('decide_paid_leave', {
        p_request_id: requestId, p_decision: decision, p_comment: comment || null, ...(asAdmin ? { p_as_admin: true } : {}),
    });
    if (error) throw error;
    return data;
}

/**
 * まとめた有給（同じまとめ番号）のうち、自分が今の段で決められる承認待ちをまとめて承認・却下する（§12 C5）。
 * asAdmin: 管理者が、まとまりの承認待ちすべての今の段を決める（§16）。
 * @returns {Promise<{ approved: number, pending: number, rejected: number }>}
 */
export async function decidePaidLeaveGroup(groupId, decision, comment, { asAdmin = false } = {}) {
    const { data, error } = await supabase.rpc('decide_paid_leave_group', {
        p_group_id: groupId, p_decision: decision, p_comment: comment || null, ...(asAdmin ? { p_as_admin: true } : {}),
    });
    if (error) throw error;
    return data;
}

/**
 * 申請書（§13）に載せる申請者の所属と、段ごとに決めた人の名前。事務・管理者はどの申請も、ほかの人は自分の申請だけ返る。
 * @param {number[]} requestIds
 * @returns {Promise<Array<{ request_id: number, worker_id: number, worker_name: string, department_id: number|null, step: number, decided_by_name: string|null }>>}
 */
export async function fetchPaidLeaveFormData(requestIds) {
    const { data, error } = await supabase.rpc('get_paid_leave_form_data', { p_request_ids: requestIds });
    if (error) throw error;
    return data || [];
}

/** 承認待ちの取り下げ（本人） */
export async function withdrawPaidLeave(requestId) {
    const { error } = await supabase.rpc('withdraw_paid_leave', { p_request_id: requestId });
    if (error) throw error;
}

/** 承認後の取り消し（本人は取得日より前だけ、事務・管理者はいつでも） */
export async function cancelPaidLeave(requestId, reason) {
    const { error } = await supabase.rpc('cancel_paid_leave', { p_request_id: requestId, p_reason: reason || null });
    if (error) throw error;
}

/** 社員の名前（作業員にも開いている名簿ビューから。承認者の名前を出すため） */
export async function fetchWorkerNameMap() {
    const { data, error } = await supabase.from('workers_directory').select('id, name');
    if (error) throw error;
    return new Map((data || []).map(w => [w.id, w.name]));
}

/**
 * 配置表・工程表に重ねる承認待ちの有給（docs/specs/paid-leave.md §4.4）。
 * RLS により、事務・管理者は全員分、ほかの人は自分と自分が承認者の申請だけが返る。
 * refreshKey が変わったら取り直す（配置表を変えると申請ができる・消えるため）。読めなくても画面は止めない。
 */
export function usePendingPaidLeaveLookup({ from, to, names, enabled = true, refreshKey }) {
    const [requests, setRequests] = useState([]);
    useEffect(() => {
        if (!enabled || !from || !to) {
            setRequests([]);
            return undefined;
        }
        let active = true;
        fetchPaidLeaveRequests({ from, to, statuses: [PAID_LEAVE_REQUEST_STATUS.PENDING] })
            .then(rows => { if (active) setRequests(rows); })
            .catch(error => console.error('承認待ちの有給の取得エラー:', error));
        return () => { active = false; };
    }, [from, to, enabled, refreshKey]);
    return useMemo(() => buildPendingLeaveLookup(requests, names), [requests, names]);
}

/**
 * 有給の設定（system_settings）。
 * alertMonths: 年 5 日の通知を出し始める月数、requestsStartOn: 申請を始めた日（これより前の日の有給は申請にならない）
 */
export async function fetchPaidLeaveSettings() {
    const { data, error } = await supabase.from('system_settings')
        .select('paid_leave_obligation_alert_months, paid_leave_requests_start_on').eq('id', 1).maybeSingle();
    if (error) throw error;
    return {
        alertMonths: data?.paid_leave_obligation_alert_months ?? 3,
        requestsStartOn: data?.paid_leave_requests_start_on ?? null,
    };
}

const ALERT_REFRESH_MS = 5 * 60 * 1000;

/**
 * ヘッダー・ホームに出す有給の知らせ（docs/specs/paid-leave.md §4.5）。
 * - queue: 自分が決める承認待ち（事務・管理者には承認者なしの申請も。proxy で見分ける）
 * - obligations / alertMonths: 年 5 日（事務・管理者だけ取る）
 * 5 分おきと reload() で取り直す。読めなくても画面は止めない。
 */
export function usePaidLeaveAlerts({ enabled = true, includeObligations = false } = {}) {
    const [state, setState] = useState({ queue: [], obligations: [], alertMonths: 3 });
    const reload = useCallback(async () => {
        if (!enabled) return;
        // 一つが読めなくても、読めたものは出す（承認待ちのバッジが年 5 日の失敗で消えないように）
        const [queue, obligations, settings] = await Promise.allSettled([
            fetchPaidLeaveApprovalQueue(),
            includeObligations ? fetchPaidLeaveObligations() : Promise.resolve([]),
            includeObligations ? fetchPaidLeaveSettings() : Promise.resolve(null),
        ]);
        [queue, obligations, settings].forEach(r => {
            if (r.status === 'rejected') console.error('有給の知らせの取得エラー:', r.reason);
        });
        setState(prev => ({
            queue: queue.status === 'fulfilled' ? queue.value : prev.queue,
            obligations: obligations.status === 'fulfilled' ? obligations.value : prev.obligations,
            alertMonths: settings.status === 'fulfilled' && settings.value ? settings.value.alertMonths : prev.alertMonths,
        }));
    }, [enabled, includeObligations]);
    useEffect(() => {
        reload();
        if (!enabled) return undefined;
        const timer = setInterval(reload, ALERT_REFRESH_MS);
        return () => clearInterval(timer);
    }, [reload, enabled]);
    return { ...state, reload };
}

/**
 * 「休み」の入り口に付ける目印（docs/specs/paid-leave.md §14）。承認のお願いと、まだ見ていない承認の結果を数える。
 * 5 分おき・画面に戻ったとき・reload() で取り直す。markSeen() で結果を見たことにする（休みの画面を開いたとき）。
 * 社員でないログイン（共有の端末など）では何も出さない。読めなくても画面は止めない。
 * @param {{ enabled?: boolean }} [options]
 */
export function useLeaveNotices({ enabled = true } = {}) {
    const [state, setState] = useState({ employeeId: null, queue: [], results: [] });
    // 最後に数えた社員と結果（markSeen はここから見たことにする時刻を決める）
    const latestRef = useRef({ employeeId: null, results: [] });
    // 社員が分かる前に休みの画面を開いた（読み込みが終わったら、そのとき数えた結果を見たことにする）
    const seenPendingRef = useRef(false);

    const reload = useCallback(async () => {
        if (!enabled) return;
        try {
            const [employeeId, queue, { data: auth }] = await Promise.all([
                fetchMyEmployeeId(),
                fetchPaidLeaveApprovalQueue(),
                supabase.auth.getUser(),
            ]);
            let results = [];
            if (employeeId) {
                const rows = await fetchPaidLeaveRequests({ workerId: employeeId, decidedAfter: readLeaveNoticeSeenAt(employeeId) });
                if (seenPendingRef.current) {
                    seenPendingRef.current = false;
                    writeLeaveNoticeSeenAt(employeeId, latestDecidedAt(unseenLeaveResults(rows, readLeaveNoticeSeenAt(employeeId), auth?.user?.id ?? null)));
                }
                // 取っているあいだに markSeen されていても戻らないよう、見た時刻は取り終えてから読み直して数える
                results = unseenLeaveResults(rows, readLeaveNoticeSeenAt(employeeId), auth?.user?.id ?? null);
            }
            latestRef.current = { employeeId, results };
            setState({ employeeId, queue, results });
        } catch (error) {
            console.error('休みの目印の取得エラー:', error);
        }
    }, [enabled]);
    useEffect(() => {
        if (!enabled) {
            latestRef.current = { employeeId: null, results: [] };
            setState({ employeeId: null, queue: [], results: [] });
            return undefined;
        }
        reload();
        const timer = setInterval(reload, ALERT_REFRESH_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') reload(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [reload, enabled]);
    const markSeen = useCallback(() => {
        const { employeeId, results } = latestRef.current;
        if (!employeeId) {
            // まだ読み込み中。終わったら、そのとき数えた結果を見たことにする
            seenPendingRef.current = true;
            return;
        }
        writeLeaveNoticeSeenAt(employeeId, latestDecidedAt(results));
        latestRef.current = { employeeId, results: [] };
        setState(prev => ({ ...prev, results: [] }));
    }, []);
    const summary = useMemo(() => summarizeLeaveNotices(state), [state]);
    return { ...summary, reload, markSeen };
}

/** トップ画面の「お知らせ」の出来事（最近 days 日。事務・管理者だけ読める。§15） */
export async function fetchPaidLeaveFeed(days = LEAVE_FEED_DAYS) {
    const { data, error } = await supabase.rpc('get_paid_leave_feed', { p_days: days });
    if (error) throw error;
    return data || [];
}

/** お知らせの出来事を消す（システム管理者だけ。申請そのものは変えない。§15 T8）。消した件数を返す */
export async function deletePaidLeaveEvents(eventIds) {
    const { data, error } = await supabase.rpc('delete_paid_leave_events', { p_ids: eventIds });
    if (error) throw error;
    return data ?? 0;
}

/**
 * トップ画面の「お知らせ」（docs/specs/paid-leave.md §15）。開いたとき・5 分おき・画面に戻ったときに取り直す（T7）。
 * 「新」の基準は、開いた時点で残っていた「前回見た時刻」（開いているあいだは変えない）。
 * 取るたびに、取った出来事のうち最も新しい時刻を「見た時刻」として残す（次に開いたときの基準。T5）。
 * 読めなくても画面は止めない（欄を出さないだけ）。
 * @param {{ userKey: string|number|null }} options ログインしている人ごと（見た時刻を分ける）
 */
export function useLeaveFeed({ userKey }) {
    const [items, setItems] = useState([]);
    const [seenAt, setSeenAt] = useState(() => readLeaveFeedSeenAt(userKey));
    useEffect(() => { setSeenAt(readLeaveFeedSeenAt(userKey)); }, [userKey]);

    const reload = useCallback(async () => {
        try {
            const next = groupLeaveFeed(await fetchPaidLeaveFeed(LEAVE_FEED_DAYS));
            setItems(next);
            const latest = latestLeaveFeedAt(next);
            const saved = readLeaveFeedSeenAt(userKey);
            if (latest && (!saved || Date.parse(latest) > Date.parse(saved))) writeLeaveFeedSeenAt(userKey, latest);
        } catch (error) {
            console.error('お知らせの取得エラー:', error);
        }
    }, [userKey]);
    useEffect(() => {
        reload();
        const timer = setInterval(reload, ALERT_REFRESH_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') reload(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [reload]);
    return { items, seenAt, reload };
}
