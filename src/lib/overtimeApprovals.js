import { supabase } from './supabase';
import { isMissingRpcError } from '../utils/supabaseErrors';

/**
 * 残業承認（OvertimeApprovals）に関する操作を集約するモジュール。
 * UIコンポーネントから supabase.from() を直接呼ばず、必ずここを経由する。
 *
 * 承認単位: 日次 × 作業員(worker_name) × 現場(project_id) で1件。
 * 対象: 残業（定時終了後の時間外）と、条件外の早出（承認が要る早出。requested_early_hours にうち早出を持つ）。
 *       条件内の早出は承認不要なので申請に含めない（docs/specs/early-overtime-travel.md）。
 * 申請起票: 日報保存時、残業合計 > 0 で pending を自動起票（既存があれば更新）。
 *           起票・更新・削除は DB 関数 save_daily_report が日報と同じトランザクションで行う。
 * 承認: 職長が自現場の pending を承認（自己承認可）。現場管理者（Projects.site_manager_1〜4_worker_id）を入れた現場では、
 *       管理者の申請は管理者 1 番目が承認し、職長は承認できない（utils/siteManagers.js、docs/specs/site-manager-overtime-approval.md）。
 * 再承認: 承認後に残業合計が変わったら pending に戻す（approved_hours で差分検知）。
 */

/**
 * 指定した現場の承認待ち残業を取得する（職長の分と現場管理者の分の振り分けは呼び出し側で splitApprovalsBySiteManager を使う）。
 * @param {number[]} projectIds - 職長、または現場管理者 1 番目を務める現場ID配列
 * @returns {Promise<Array>}
 */
export async function fetchPendingApprovals(projectIds) {
    if (!projectIds || projectIds.length === 0) return [];
    const { data, error } = await supabase
        .from('OvertimeApprovals')
        .select('*')
        .in('project_id', projectIds.map(Number))
        .eq('status', 'pending')
        .order('date', { ascending: true });
    if (error) throw error;
    return data || [];
}

/**
 * 残業申請を承認する（DB 関数 approve_overtime）。
 * worker ロールは承認テーブルに直接書けないため、職長かどうかを DB 側で確認する RPC を使う。
 *
 * 職長が一覧で見た申請（時間と更新日時）を渡すと、その後に作業員が時間を直していたとき承認せずに
 * 競合のエラー（code 'PT409'）になる（docs/specs/daily-report-db-hardening.md §4.6 DB-6）。
 * 見た値を受け取る DB 関数が無い（マイグレーション 20261120010000 の適用前）ときは、見た値を渡さずに呼び直す。
 * @param {number} id                 - OvertimeApprovals.id
 * @param {string} approverName       - 承認者（職長）名
 * @param {number} [approverWorkerId] - 承認者の作業員 ID（職長判定用）
 * @param {{ requested_hours?: number|null, updated_at?: string|null }} [seen] - 一覧で見た申請
 */
export async function approveOvertime(id, approverName, approverWorkerId, seen) {
    const base = {
        p_id: id,
        p_approver_name: approverName,
        p_approver_worker_id: approverWorkerId ?? null,
    };
    const expected = {};
    if (seen?.requested_hours != null) expected.p_expected_hours = Number(seen.requested_hours);
    if (seen?.updated_at) expected.p_expected_updated_at = seen.updated_at;
    let { error } = await supabase.rpc('approve_overtime', { ...base, ...expected });
    if (isMissingRpcError(error) && Object.keys(expected).length > 0) {
        ({ error } = await supabase.rpc('approve_overtime', base));
    }
    if (error) throw error;
}

/**
 * その現場・その日・その作業員の残業申請を取得する。編集時の理由の初期表示と、
 * 送信で承認済みの残業が承認待ちに戻ったかの判定に使う。
 * @param {number|string} projectId
 * @param {string} workerName
 * @param {string} date - 'YYYY-MM-DD'
 * @returns {Promise<{ reason: string, status: string|null, approved_hours: number|null }>}
 *   申請が無ければ { reason: '', status: null, approved_hours: null }
 */
export async function fetchDayOvertimeApproval(projectId, workerName, date) {
    const { data, error } = await supabase
        .from('OvertimeApprovals')
        .select('reason, status, approved_hours')
        .eq('project_id', Number(projectId))
        .eq('worker_name', workerName)
        .eq('date', date)
        .maybeSingle();
    if (error) throw error;
    return {
        reason: data?.reason || '',
        status: data?.status ?? null,
        approved_hours: data?.approved_hours == null ? null : Number(data.approved_hours),
    };
}

/**
 * 帳票出力用: 指定作業員の期間内の承認レコードを取得する。
 * @param {string} workerName
 * @param {string} startDate - 'YYYY-MM-DD'
 * @param {string} endDate   - 'YYYY-MM-DD'
 * @returns {Promise<Array>}
 */
export async function fetchApprovalsForReport(workerName, startDate, endDate) {
    const { data, error } = await supabase
        .from('OvertimeApprovals')
        .select('*')
        .eq('worker_name', workerName)
        .gte('date', startDate)
        .lte('date', endDate);
    if (error) throw error;
    return data || [];
}
