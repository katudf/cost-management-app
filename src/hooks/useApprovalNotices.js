import { useCallback, useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import { acknowledgeApprovals, fetchUnacknowledgedApprovals } from '../lib/approvalNotices';
import { describeSaveError } from '../utils/dailyReportSave';

/**
 * 作業員画面: 本人がまだ確認していない「承認されました」のお知らせ（残業・作業手当）。
 * @param {object} params
 * @param {{ id: number, name: string } | null} params.worker 表示中の作業員
 * @param {{ current: { name: string|null } }} params.workerRef いまの作業員（読み込みの途中で切り替わったかの判定用）
 */
export function useApprovalNotices({ worker, workerRef }) {
    const { showToast } = useToast();
    const [approvalNotices, setApprovalNotices] = useState([]);
    const [isAcknowledging, setIsAcknowledging] = useState(false);

    // 本人の「承認されました」のお知らせを読み込む（共有アカウントのため、選んだ作業員の分だけ）
    const loadApprovalNotices = useCallback(async () => {
        if (!worker?.name) { setApprovalNotices([]); return; }
        try {
            const notices = await fetchUnacknowledgedApprovals(worker.name);
            // 読み込み中に作業員が切り替わっていたら反映しない
            if (workerRef.current.name === worker.name) setApprovalNotices(notices);
        } catch (e) {
            // お知らせは補助的な表示なので、読めなくても日報の入力は止めない（知らせるだけ）
            console.error('Failed to load approval notices:', e);
            showToast('承認のお知らせを読み込めませんでした。電波の良いところで画面を読み込み直してください。', 'warning');
        }
    }, [worker, workerRef, showToast]);

    useEffect(() => { loadApprovalNotices(); }, [loadApprovalNotices]);

    // お知らせを確認済みにする（表示中のものをまとめて）
    const handleAcknowledgeNotices = async () => {
        if (!worker || approvalNotices.length === 0) return;
        setIsAcknowledging(true);
        try {
            await acknowledgeApprovals({
                workerName: worker.name,
                workerId: worker.id,
                notices: approvalNotices,
            });
            setApprovalNotices([]);
        } catch (e) {
            console.error('Acknowledge approvals error:', e);
            showToast(describeSaveError(e, { action: '確認', fallback: 'お知らせの確認を記録できませんでした。' }), 'error');
        } finally {
            setIsAcknowledging(false);
        }
    };

    return { approvalNotices, isAcknowledging, loadApprovalNotices, handleAcknowledgeNotices };
}
