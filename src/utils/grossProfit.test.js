import { describe, it, expect } from 'vitest';
import { summarizeLedgerCosts, calcGrossProfit, subtotalFromTotal } from './grossProfit';
import { floorYen } from './yenRounding';

const NO_LEDGER = summarizeLedgerCosts([]);

describe('summarizeLedgerCosts', () => {
    it('仕入の税抜だけを数え、支払の行は数えない。返品（マイナス）は引く', () => {
        expect(summarizeLedgerCosts([
            { entry_type: '仕入', cost_element: '材料費', amount_excl_tax: 1000 },
            { entry_type: '仕入', cost_element: '材料費', amount_excl_tax: -200 },
            { entry_type: '仕入', cost_element: null, amount_excl_tax: 50 },
            { entry_type: '仕入', cost_element: '外注費', amount_excl_tax: 3000 },
            { entry_type: '振込', cost_element: '材料費', payment_amount: 1100 },
        ])).toEqual({ count: 4, materialCost: 850, outsourceCost: 3000, unknownCount: 0 });
    });

    it('税抜が空なら 税込 − 消費税、それも無ければ金額不明', () => {
        expect(summarizeLedgerCosts([
            { entry_type: '仕入', amount_excl_tax: null, amount_incl_tax: 1100, tax_amount: 100 },
            { entry_type: '仕入', amount_excl_tax: null, amount_incl_tax: null },
        ])).toEqual({ count: 2, materialCost: 1000, outsourceCost: 0, unknownCount: 1 });
    });
});

describe('calcGrossProfit', () => {
    const ledger = { count: 3, materialCost: 100000, outsourceCost: 200000, unknownCount: 0 };

    it('契約金額 − (労務費 + 協力業者費 + 材料費など)', () => {
        const r = calcGrossProfit({ contractAmount: 1000000, laborCost: 350000, subcontractorCost: 0, ledger: { ...ledger, outsourceCost: 0 } });
        expect(r).toMatchObject({ totalCost: 450000, profit: 550000, rate: 55, isOutsourceExcluded: false });
    });

    it('協力業者費があるときは台帳の外注費を足さず、無いときだけ使う', () => {
        const both = calcGrossProfit({ contractAmount: 1000000, laborCost: 0, subcontractorCost: 210000, ledger });
        expect(both).toMatchObject({ subcontractTotal: 210000, totalCost: 310000, isOutsourceExcluded: true });
        const only = calcGrossProfit({ contractAmount: 1000000, laborCost: 0, subcontractorCost: 0, ledger });
        expect(only).toMatchObject({ subcontractTotal: 200000, totalCost: 300000, isOutsourceExcluded: false });
    });

    it('契約金額が未入力、または原価がまだ無いときは粗利を出さない', () => {
        expect(calcGrossProfit({ contractAmount: null, laborCost: 1000, subcontractorCost: 0, ledger: NO_LEDGER }).profit).toBeNull();
        expect(calcGrossProfit({ contractAmount: 1000, laborCost: 0, subcontractorCost: 0, ledger: NO_LEDGER })).toMatchObject({ profit: null, hasCost: false });
    });

    it('契約金額 0 円は未入力と区別し、粗利率は出さない', () => {
        expect(calcGrossProfit({ contractAmount: 0, laborCost: 1000, subcontractorCost: 0, ledger: NO_LEDGER })).toMatchObject({ profit: -1000, rate: null });
    });
});

describe('subtotalFromTotal', () => {
    it('見積の税込合計（消費税は切り捨て）から税抜合計に戻る', () => {
        for (const rate of [0.1, 0.08, 0]) {
            for (const n of [0, 1, 9, 10, 11, 19, 999, 1234567, 33333333, 100000005]) {
                expect(subtotalFromTotal(n + floorYen(n * rate), rate)).toBe(n);
            }
        }
    });
});
