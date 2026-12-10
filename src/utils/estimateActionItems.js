import { ESTIMATE_STATUS } from './constants';

/**
 * 見積の「要対応」を分ける（docs/roadmap.md P1-5 / U-10）。
 * - 自分が動く件（赤バッジに数える）
 *   - 承認依頼が自分宛て（approver_staff_id が自分）→ 承認するか差し戻す
 *   - 自分の見積が差し戻された（staff_id が自分）→ 直して依頼し直す
 * - 相手を待っている件（バッジに数えない）
 *   - 自分が出した承認依頼がまだ承認されていない
 * 新しい順（updated_at → created_at）に並べる。
 */
const newestFirst = (a, b) =>
    String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));

export const ESTIMATE_ACTION_KIND = {
    APPROVE: 'approve',
    FIX_RETURNED: 'fix_returned',
};

export const buildEstimateActionItems = (estimates, staffId) => {
    if (!staffId) return { mine: [], waiting: [] };
    const mine = [];
    const waiting = [];
    for (const e of estimates || []) {
        if (!e || e.deleted_at) continue;
        if (e.status === ESTIMATE_STATUS.PENDING && e.approver_staff_id === staffId) {
            mine.push({ kind: ESTIMATE_ACTION_KIND.APPROVE, estimate: e });
        } else if (e.status === ESTIMATE_STATUS.RETURNED && e.staff_id === staffId) {
            mine.push({ kind: ESTIMATE_ACTION_KIND.FIX_RETURNED, estimate: e });
        } else if (e.status === ESTIMATE_STATUS.PENDING && e.staff_id === staffId) {
            waiting.push(e);
        }
    }
    mine.sort((a, b) => newestFirst(a.estimate, b.estimate));
    waiting.sort(newestFirst);
    return { mine, waiting };
};

/** 画面に出す1行の文言 */
export const estimateActionLabel = (item) => {
    const e = item.estimate;
    const name = [e.estimate_number, e.title || e.customer?.name].filter(Boolean).join(' ') || '（名称なし）';
    if (item.kind === ESTIMATE_ACTION_KIND.APPROVE) {
        return `承認依頼: ${name}${e.staff?.name ? `（${e.staff.name}）` : ''}`;
    }
    return `差し戻し: ${name}`;
};
