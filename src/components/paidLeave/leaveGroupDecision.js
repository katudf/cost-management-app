import { PAID_LEAVE_DECISION } from '../../utils/constants';
import { formatDays, isShortForApproval } from '../../utils/paidLeaveUtils';
import { formatLeaveRange, groupAvailableDays } from '../../utils/leaveScreenUtils';

/**
 * まとめて承認・却下する前の確かめ（docs/specs/paid-leave.md §12 C5）。「休み」画面と管理者の有給タブで使う。
 * 却下は理由を聞き、承認は残日数が足りないときだけ確かめる。
 * @param {Array} items 承認待ちの一覧（get_paid_leave_approval_queue）のうち、同じまとめ番号の行
 * @param {string} decision PAID_LEAVE_DECISION
 * @param {{ confirm: Function, prompt: Function, showToast: Function }} ui
 * @returns {Promise<{ ok: boolean, comment: string|null }>}
 */
export async function askGroupDecision(items, decision, { confirm, prompt, showToast }) {
    const first = items[0];
    const days = items.reduce((n, i) => n + Number(i.days), 0);
    const range = formatLeaveRange(first.leave_date, items[items.length - 1].leave_date);
    if (decision === PAID_LEAVE_DECISION.REJECTED) {
        const comment = await prompt({
            title: '有給をまとめて却下',
            message: `${first.worker_name} さんの ${range}（${formatDays(days)} 日）をまとめて却下します。理由を入れてください（本人に伝わります）。`,
            placeholder: '却下の理由',
            confirmText: 'まとめて却下する',
        });
        if (comment === null) return { ok: false, comment: null };
        if (!comment.trim()) {
            showToast('却下の理由を入れてください', 'error');
            return { ok: false, comment: null };
        }
        return { ok: true, comment: comment.trim() };
    }
    if (items.some(isShortForApproval)) {
        const ok = await confirm({
            title: '残日数が足りません',
            message: `${first.worker_name} さんは使える残りが ${formatDays(groupAvailableDays(items))} 日で、この申請は ${formatDays(days)} 日です。それでもまとめて承認しますか？`,
            confirmText: 'まとめて承認する',
        });
        if (!ok) return { ok: false, comment: null };
    }
    return { ok: true, comment: null };
}

/** まとめて決めた結果のトースト（decide_paid_leave_group の戻り値から） */
export const groupDecisionMessage = (result) => {
    if (result?.rejected) return `${formatDays(result.rejected)} 日を却下しました`;
    if (result?.pending && !result?.approved) return `${formatDays(result.pending)} 日を承認しました（次の段の承認待ちになりました）`;
    return `${formatDays((result?.approved || 0) + (result?.pending || 0))} 日を承認しました`;
};
