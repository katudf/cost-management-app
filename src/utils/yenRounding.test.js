import { describe, it, expect } from 'vitest';
import { truncateYen, floorYen } from './yenRounding';
import { calcTotals } from '../supabaseEstimates';
import { computeAutoAmount, computeEstimateCalc } from '../estimate-editor/estimateCalc';
import { ITEM_TYPE } from './constants';

describe('truncateYen（明細の金額・円未満切り捨て）', () => {
    it('円未満を切り捨てる', () => {
        expect(truncateYen(0.5 * 333)).toBe(166);
        expect(truncateYen(166.9)).toBe(166);
    });
    it('浮動小数の誤差で 1 円ずれない', () => {
        expect(0.29 * 100).toBeLessThan(29); // 28.999999999999996
        expect(truncateYen(0.29 * 100)).toBe(29);
        expect(truncateYen(1.1 * 100)).toBe(110);
    });
    it('マイナス（値引き）は 0 に近い側へ切り捨てる', () => {
        expect(truncateYen(-166.5)).toBe(-166);
        expect(Object.is(truncateYen(-0.4), 0)).toBe(true);
    });
    it('数値にできない値は 0', () => {
        expect(truncateYen('')).toBe(0);
        expect(truncateYen('abc')).toBe(0);
        expect(truncateYen(undefined)).toBe(0);
    });
});

describe('floorYen（消費税・NET の切り捨て）', () => {
    it('DB の floor と同じく小さい側へ切り捨てる', () => {
        expect(floorYen(16.65)).toBe(16);
        expect(floorYen(-0.5)).toBe(-1);
    });
    it('掛率 57% で 1 円少なくならない', () => {
        expect(Math.floor(100 * (57 / 100))).toBe(56); // 以前の計算
        expect(calcTotals([{ item_type: ITEM_TYPE.ITEM, amount: 100 }], 0.1, { type: 'perc', perc: 57 }).net).toBe(57);
    });
});

describe('見積の金額が円単位になる', () => {
    it('数量 × 単価の自動計算は円未満を切り捨てる', () => {
        expect(computeAutoAmount({ quantity: 0.5, unit_price: 333, amount: '' }).amount).toBe(166);
    });

    it('鑑の合計・税込が整数になり、DB と同じ式（Σ金額 + floor(Σ × 税率)）と一致する', () => {
        const sheets = [{ id: 's1' }];
        const items = [
            { _uid: 'a', sheet_id: 's1', item_type: ITEM_TYPE.ITEM, name: 'A', quantity: 1.1, unit_price: 100, amount: '' },
            { _uid: 'b', sheet_id: 's1', item_type: ITEM_TYPE.ITEM, name: 'B', quantity: 1.1, unit_price: 100, amount: '' },
            { _uid: 'c', sheet_id: 's1', item_type: ITEM_TYPE.ITEM, name: 'C', quantity: 0.5, unit_price: 333, amount: '' },
        ];
        const { resolvedItems } = computeEstimateCalc(sheets, items);
        const amounts = resolvedItems.map(r => r.amount);
        expect(amounts).toEqual([110, 110, 166]);
        const totals = calcTotals(resolvedItems, 0.1);
        const sum = amounts.reduce((a, b) => a + b, 0);
        expect(totals.subtotal).toBe(386);
        expect(totals.total).toBe(sum + Math.floor(sum * 0.1));
        expect(Number.isInteger(totals.total)).toBe(true);
    });

    it('保存済みの端数付き金額も、読み込み後の計算では円単位に直る', () => {
        const sheets = [{ id: 's1' }];
        const items = [{ _uid: 'a', sheet_id: 's1', item_type: ITEM_TYPE.ITEM, name: 'A', quantity: 0.5, unit_price: 333, amount: 166.5 }];
        expect(computeEstimateCalc(sheets, items).resolvedItems[0].amount).toBe(166);
    });
});
