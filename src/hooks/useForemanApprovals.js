import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import { approveOvertime, fetchPendingApprovals } from '../lib/overtimeApprovals';
import { approveWorkAllowance, fetchPendingWorkAllowanceApprovals } from '../lib/workAllowanceApprovals';
import { describeSaveError } from '../utils/dailyReportSave';
import { isSiteManagerApprover, splitApprovalsBySiteManager } from '../utils/siteManagers';

/**
 * 作業員画面: 職長と現場管理者 1 番目の人が承認する、残業と作業手当の申請。
 * @param {object} params
 * @param {{ id: number, name: string } | null} params.worker 表示中の作業員
 * @param {object[]} params.projects
 * @param {object[]} params.workerDirectory 名簿の全員（現場管理者の名前との照合用）
 * @param {() => void} params.onApproved 承認できたときに呼ぶ（自分あてのお知らせを取り直す）
 */
export function useForemanApprovals({ worker, projects, workerDirectory, onApproved }) {
    const { showToast } = useToast();
    // 職長: 承認待ちの残業申請リスト
    const [pendingApprovals, setPendingApprovals] = useState([]);
    // 現場管理者 1 番目の人が承認する、管理者の残業申請
    const [pendingManagerApprovals, setPendingManagerApprovals] = useState([]);
    const [approvingId, setApprovingId] = useState(null);
    // 職長: 承認待ちの作業手当申請リスト
    const [pendingAllowanceApprovals, setPendingAllowanceApprovals] = useState([]);
    const [approvingAllowanceId, setApprovingAllowanceId] = useState(null);

    // 職長が担当する全現場の承認待ち残業を読み込む（現場管理者の申請は管理者 1 番目が承認するので除く）
    const loadForemanPendingApprovals = useCallback(async () => {
        if (!worker) { setPendingApprovals([]); return; }
        const foremanProjectIds = projects
            .filter(p => p.foreman_worker_id === worker.id)
            .map(p => p.id);
        if (foremanProjectIds.length === 0) { setPendingApprovals([]); return; }
        try {
            const data = await fetchPendingApprovals(foremanProjectIds);
            setPendingApprovals(splitApprovalsBySiteManager(data, projects, workerDirectory).otherApps);
        } catch (e) {
            console.error('Failed to load pending approvals:', e);
        }
    }, [worker, projects, workerDirectory]);

    // 現場管理者 1 番目の人が承認する、全現場の管理者の承認待ち残業を読み込む
    const loadManagerPendingApprovals = useCallback(async () => {
        if (!worker) { setPendingManagerApprovals([]); return; }
        const approverProjectIds = projects
            .filter(p => isSiteManagerApprover(p, worker.id))
            .map(p => p.id);
        if (approverProjectIds.length === 0) { setPendingManagerApprovals([]); return; }
        try {
            const data = await fetchPendingApprovals(approverProjectIds);
            setPendingManagerApprovals(splitApprovalsBySiteManager(data, projects, workerDirectory).managerApps);
        } catch (e) {
            console.error('Failed to load pending site manager approvals:', e);
        }
    }, [worker, projects, workerDirectory]);

    const loadPendingApprovals = useCallback(
        () => Promise.all([loadForemanPendingApprovals(), loadManagerPendingApprovals()]),
        [loadForemanPendingApprovals, loadManagerPendingApprovals],
    );

    useEffect(() => { loadPendingApprovals(); }, [loadPendingApprovals]);

    // 残業申請を承認する
    const handleApproveOvertime = async (id) => {
        setApprovingId(id);
        try {
            // 一覧で見た時間・更新日時を渡し、その後に作業員が直していたら承認しない
            const seen = pendingApprovals.find(a => a.id === id) || pendingManagerApprovals.find(a => a.id === id);
            await approveOvertime(id, worker.name, worker.id, seen);
            await loadPendingApprovals();
            onApproved();
            showToast('残業を承認しました。', 'success');
        } catch (e) {
            console.error('Approve overtime error:', e);
            showToast(describeSaveError(e, { action: '承認', fallback: '承認に失敗しました。' }), 'error');
            // 他の端末で承認・取り消し済みのこともあるので一覧を取り直す
            loadPendingApprovals();
        } finally {
            setApprovingId(null);
        }
    };

    // 職長が担当する全現場の承認待ち作業手当を読み込む
    const loadPendingAllowanceApprovals = useCallback(async () => {
        if (!worker) { setPendingAllowanceApprovals([]); return; }
        const foremanProjectIds = projects
            .filter(p => p.foreman_worker_id === worker.id)
            .map(p => p.id);
        if (foremanProjectIds.length === 0) { setPendingAllowanceApprovals([]); return; }
        try {
            const data = await fetchPendingWorkAllowanceApprovals(foremanProjectIds);
            setPendingAllowanceApprovals(data);
        } catch (e) {
            console.error('Failed to load pending work allowance approvals:', e);
        }
    }, [worker, projects]);

    useEffect(() => { loadPendingAllowanceApprovals(); }, [loadPendingAllowanceApprovals]);

    // 作業手当申請を承認する
    const handleApproveWorkAllowance = async (id) => {
        setApprovingAllowanceId(id);
        try {
            // 一覧で見た作業・更新日時を渡し、その後に作業員が直していたら承認しない
            await approveWorkAllowance(id, worker.name, worker.id, pendingAllowanceApprovals.find(a => a.id === id));
            await loadPendingAllowanceApprovals();
            onApproved();
            showToast('作業手当を承認しました。', 'success');
        } catch (e) {
            console.error('Approve work allowance error:', e);
            showToast(describeSaveError(e, { action: '承認', fallback: '承認に失敗しました。' }), 'error');
            loadPendingAllowanceApprovals();
        } finally {
            setApprovingAllowanceId(null);
        }
    };

    return {
        pendingApprovals, pendingManagerApprovals, approvingId, loadPendingApprovals, handleApproveOvertime,
        pendingAllowanceApprovals, approvingAllowanceId, loadPendingAllowanceApprovals, handleApproveWorkAllowance,
    };
}
