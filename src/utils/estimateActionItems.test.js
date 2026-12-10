import { describe, it, expect } from 'vitest';
import { buildEstimateActionItems, estimateActionLabel, ESTIMATE_ACTION_KIND } from './estimateActionItems';
import { ESTIMATE_STATUS } from './constants';

const me = 1;
const other = 2;
const est = (id, status, staff_id, approver_staff_id, updated_at = '2026-12-01') =>
    ({ id, status, staff_id, approver_staff_id, updated_at, estimate_number: `N-${id}`, title: `件名${id}` });

describe('buildEstimateActionItems', () => {
    it('自分宛ての承認依頼と、自分の差し戻しを「自分が動く件」にする', () => {
        const { mine, waiting } = buildEstimateActionItems([
            est(1, ESTIMATE_STATUS.PENDING, other, me),
            est(2, ESTIMATE_STATUS.RETURNED, me, other),
            est(3, ESTIMATE_STATUS.PENDING, me, other),
            est(4, ESTIMATE_STATUS.RETURNED, other, me),
            est(5, ESTIMATE_STATUS.APPROVED, me, other),
        ], me);
        expect(mine.map(i => [i.estimate.id, i.kind])).toEqual([
            [1, ESTIMATE_ACTION_KIND.APPROVE],
            [2, ESTIMATE_ACTION_KIND.FIX_RETURNED],
        ]);
        expect(waiting.map(e => e.id)).toEqual([3]);
    });
    it('新しい順に並べる', () => {
        const { mine } = buildEstimateActionItems([
            est(1, ESTIMATE_STATUS.PENDING, other, me, '2026-12-01'),
            est(2, ESTIMATE_STATUS.PENDING, other, me, '2026-12-05'),
        ], me);
        expect(mine.map(i => i.estimate.id)).toEqual([2, 1]);
    });
    it('ログイン中の担当者が分からなければ空', () => {
        expect(buildEstimateActionItems([est(1, ESTIMATE_STATUS.PENDING, other, null)], null)).toEqual({ mine: [], waiting: [] });
    });
    it('削除済みは数えない', () => {
        const e = { ...est(1, ESTIMATE_STATUS.PENDING, other, me), deleted_at: '2026-12-02' };
        expect(buildEstimateActionItems([e], me).mine).toEqual([]);
    });
});

describe('estimateActionLabel', () => {
    it('種類ごとの文言', () => {
        expect(estimateActionLabel({ kind: ESTIMATE_ACTION_KIND.APPROVE, estimate: { ...est(1), staff: { name: '山田' } } }))
            .toBe('承認依頼: N-1 件名1（山田）');
        expect(estimateActionLabel({ kind: ESTIMATE_ACTION_KIND.FIX_RETURNED, estimate: est(2) }))
            .toBe('差し戻し: N-2 件名2');
    });
});
