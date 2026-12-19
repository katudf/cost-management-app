import { describe, it, expect } from 'vitest';
import {
    parseReiwaPeriod,
    isPeriodWithinOneYear,
    resolveLedgerDate,
    buildDetailColMap,
    parseSupplierDetailRows,
    computeRunningBalances,
    sumLedger,
    summarizeImport,
    findOverlappingEntries,
    parseLedgerNumber,
    supplierNameKey,
    alignSupplierNames,
    carryOverReplacedFields,
} from './supplierLedger';

const HEADER = ['日付', '仕入先CD', '仕入先名', '工事CD', '工事名', '名称', '仕様', '数量', '単位', '単価', '税抜金額', '消費税', '税込金額'];
const R4 = { start: '2022-01-01', end: '2022-12-31' };

describe('parseReiwaPeriod', () => {
    it('ファイル名の出力期間を西暦にする', () => {
        expect(parseReiwaPeriod('仕入明細表_令和4年01月01日～令和4年12月31日.xlsx')).toEqual(R4);
        expect(parseReiwaPeriod('令和４年１０月１日〜令和５年３月３１日')).toEqual({ start: '2022-10-01', end: '2023-03-31' });
    });
    it('読めない・逆順・ない日付は null', () => {
        expect(parseReiwaPeriod('仕入明細表.xlsx')).toBeNull();
        expect(parseReiwaPeriod('令和5年01月01日～令和4年12月31日')).toBeNull();
        expect(parseReiwaPeriod('令和4年02月30日～令和4年12月31日')).toBeNull();
        expect(parseReiwaPeriod(null)).toBeNull();
    });
});

describe('resolveLedgerDate', () => {
    it('1 年の期間なら MM/DD に年を補う', () => {
        expect(resolveLedgerDate('06/30', R4)).toBe('2022-06-30');
        expect(resolveLedgerDate('1/5', R4)).toBe('2022-01-05');
    });
    it('年をまたぐ期間でも 1 年以内なら月で年が決まる', () => {
        const p = { start: '2022-10-01', end: '2023-03-31' };
        expect(resolveLedgerDate('12/19', p)).toBe('2022-12-19');
        expect(resolveLedgerDate('01/31', p)).toBe('2023-01-31');
        expect(resolveLedgerDate('06/30', p)).toBeNull(); // 期間の外
    });
    it('1 年を超える期間・期間なしでは年を決めない', () => {
        expect(resolveLedgerDate('06/30', { start: '2022-01-01', end: '2026-12-31' })).toBeNull();
        expect(resolveLedgerDate('06/30', null)).toBeNull();
        expect(isPeriodWithinOneYear({ start: '2024-01-01', end: '2024-12-31' })).toBe(true); // うるう年
    });
    it('年付きの日付・Date・存在しない日付', () => {
        expect(resolveLedgerDate('2022/07/09', null)).toBe('2022-07-09');
        expect(resolveLedgerDate(new Date(2022, 6, 9), null)).toBe('2022-07-09');
        expect(resolveLedgerDate('02/29', R4)).toBeNull();
        expect(resolveLedgerDate('', R4)).toBeNull();
    });
});

describe('buildDetailColMap', () => {
    it('単価と単位・税抜と税込を取り違えない', () => {
        const map = buildDetailColMap(HEADER);
        expect(map.unit).toBe(8);
        expect(map.unit_price).toBe(9);
        expect(map.amount_excl_tax).toBe(10);
        expect(map.amount_incl_tax).toBe(12);
        expect(map.cost_element).toBe(-1);
    });
    it('見出しの空白・全角を無視する', () => {
        expect(buildDetailColMap(['日 付', '仕入先ＣＤ', '仕入先名']).supplier_code).toBe(1);
    });
});

describe('parseSupplierDetailRows', () => {
    const rows = [
        ['仕入明細表'],
        HEADER,
        ['06/30', '012', 'サンリード㈱', 888000, '在庫分', '6月分仕入', null, 1, '式', null, 94250, 9425, 103675],
        ['07/09', '012', 'サンリード㈱', '4-006000', '管理棟階段壁修繕工事', 'ﾋﾞｭｰﾄｯﾌﾟ', '4kg', -1, 'ｾｯﾄ', 5400, -5400, -540, -5940],
        [],
        ['13/01', '012', 'サンリード㈱', null, null, '日付が変', null, 1, null, 1, 1, 0, 1],
        ['07/10', null, '', null, null, '仕入先なし', null, 1, null, 1, 1, 0, 1],
        [null, null, null, null, null, '合計', null, null, null, null, 0, 0, 0],
    ];
    const { entries, errors, headerFound } = parseSupplierDetailRows(rows, { period: R4, sourceFile: 'a.xlsx' });

    it('見出しの下の行を台帳の行にする', () => {
        expect(headerFound).toBe(true);
        expect(entries).toHaveLength(2);
        expect(entries[0]).toMatchObject({
            entry_date: '2022-06-30', entry_type: '仕入', supplier_code: '012', supplier_name: 'サンリード㈱',
            project_code: '888000', unit_price: null, amount_excl_tax: 94250, amount_incl_tax: 103675,
            payment_amount: null, sort_order: 1, source_file: 'a.xlsx', source_row: 3,
        });
    });
    it('マイナスの行（返品）をそのまま読む', () => {
        expect(entries[1]).toMatchObject({ quantity: -1, amount_incl_tax: -5940, project_code: '4-006000', spec: '4kg', sort_order: 2 });
    });
    it('読めない行は行番号つきで返し、合計行は読み飛ばす', () => {
        expect(errors).toEqual([
            { row: 6, message: '日付「13/01」の年を決められません（出力期間を確かめてください）' },
            { row: 7, message: '仕入先名がありません' },
        ]);
    });
    it('見出しがなければ headerFound=false', () => {
        expect(parseSupplierDetailRows([['a', 'b']], { period: R4 }).headerFound).toBe(false);
    });
});

describe('computeRunningBalances', () => {
    const entries = [
        { id: 3, supplier_name: 'A', entry_date: '2022-07-30', sort_order: 0, payment_amount: 103675, source_balance: 5940 },
        { id: 1, supplier_name: 'A', entry_date: '2022-06-30', sort_order: 0, amount_incl_tax: 103675, source_balance: 103675 },
        { id: 2, supplier_name: 'A', entry_date: '2022-07-09', sort_order: 0, amount_incl_tax: 5940, source_balance: null },
        { id: 5, supplier_name: 'B', entry_date: '2022-01-01', sort_order: 2, amount_incl_tax: 100, source_balance: 999 },
        { id: 4, supplier_name: 'B', entry_date: '2022-01-01', sort_order: 1, payment_amount: 300, source_balance: -300 },
    ];
    const map = computeRunningBalances(entries);
    it('仕入先ごとに 日付 → sort_order の順で 税込 − 支払 を足し上げる', () => {
        expect(map.get(1).balance).toBe(103675);
        expect(map.get(2).balance).toBe(109615);
        expect(map.get(3).balance).toBe(5940);
        expect(map.get(4).balance).toBe(-300); // 前払いでマイナス
        expect(map.get(5).balance).toBe(-200);
    });
    it('元データの差引残高と合わない行だけ mismatch', () => {
        expect([1, 2, 3, 4, 5].map((id) => map.get(id).mismatch)).toEqual([false, false, false, false, true]);
    });
    it('sumLedger', () => {
        expect(sumLedger(entries)).toEqual({ excl: 0, tax: 0, incl: 109715, payment: 103975 });
    });
});

describe('summarizeImport / findOverlappingEntries', () => {
    const entries = [
        { supplier_name: 'B', entry_date: '2022-03-01', project_code: '4-006000', amount_incl_tax: 10 },
        { supplier_name: 'A', entry_date: '2022-01-05', project_code: '888000', amount_incl_tax: 20 },
        { supplier_name: 'A', entry_date: '2022-02-05', project_code: '888000', amount_incl_tax: 30 },
    ];
    it('件数・期間・工事コードの一致・仕入先ごとの合計', () => {
        const s = summarizeImport(entries, [{ id: 1, project_code: '4-006000' }, { id: 2, project_code: null }]);
        expect(s).toMatchObject({ count: 3, minDate: '2022-01-05', maxDate: '2022-03-01', linked: 1 });
        expect(s.unmatchedCodes).toEqual([{ code: '888000', count: 2 }]);
        expect(s.suppliers.map((x) => [x.name, x.count, x.incl])).toEqual([['A', 2, 50], ['B', 1, 10]]);
    });
    it('同じ仕入先・期間内の「仕入」の行だけを重なりとする', () => {
        const existing = [
            { id: 1, supplier_name: 'A', entry_date: '2022-06-30', entry_type: '仕入' },
            { id: 2, supplier_name: 'A', entry_date: '2022-06-30', entry_type: '振込' },
            { id: 3, supplier_name: 'C', entry_date: '2022-06-30', entry_type: '仕入' },
            { id: 4, supplier_name: 'A', entry_date: '2023-01-01', entry_type: '仕入' },
        ];
        expect(findOverlappingEntries(existing, entries, R4).map((e) => e.id)).toEqual([1]);
        // 期間がなければ取り込む行の最小〜最大日付で見る
        expect(findOverlappingEntries(existing, entries, null)).toEqual([]);
    });
});

describe('parseLedgerNumber', () => {
    it('△▲ のマイナス・全角数字・カンマ・円を読む', () => {
        expect(parseLedgerNumber('△5,940')).toEqual({ value: -5940, ok: true });
        expect(parseLedgerNumber('▲1,000円')).toEqual({ value: -1000, ok: true });
        expect(parseLedgerNumber('１２，３４５')).toEqual({ value: 12345, ok: true });
        expect(parseLedgerNumber(-540)).toEqual({ value: -540, ok: true });
        expect(parseLedgerNumber('')).toEqual({ value: null, ok: true });
    });
    it('数値でない文字は ok=false', () => {
        expect(parseLedgerNumber('一式').ok).toBe(false);
    });
    it('読めない金額の行は取り込まずに行番号つきで返す', () => {
        const HEADER = ['日付', '仕入先名', '税込金額'];
        const { entries, errors } = parseSupplierDetailRows(
            [HEADER, ['06/30', 'A', '△5,940'], ['07/01', 'A', '不明']],
            { period: { start: '2022-01-01', end: '2022-12-31' } });
        expect(entries.map((e) => e.amount_incl_tax)).toEqual([-5940]);
        expect(errors).toEqual([{ row: 3, message: '税込金額「不明」を数値として読めません' }]);
    });
});

describe('alignSupplierNames', () => {
    const existing = [
        { supplier_name: '㈱山喜', supplier_code: null },
        { supplier_name: 'サンリード㈱', supplier_code: '012' },
        { supplier_name: '岩手共販㈱' }, { supplier_name: '岩手共販(株) 盛岡' },
    ];
    it('会社の種類の書き方・全角半角の違いを既存の名前にそろえる', () => {
        expect(supplierNameKey('株式会社 山喜')).toBe(supplierNameKey('㈱山喜'));
        const { entries, renamed } = alignSupplierNames([
            { supplier_name: '(株)山喜' }, { supplier_name: '株式会社山喜' }, { supplier_name: '新しい仕入先' },
        ], existing);
        expect(entries.map((e) => e.supplier_name)).toEqual(['㈱山喜', '㈱山喜', '新しい仕入先']);
        expect(renamed).toEqual([
            { from: '(株)山喜', to: '㈱山喜', count: 1 },
            { from: '株式会社山喜', to: '㈱山喜', count: 1 },
        ]);
    });
    it('仕入先CDが同じなら名前が違ってもそろえる', () => {
        const { entries } = alignSupplierNames([{ supplier_name: 'サンリード', supplier_code: '012' }], existing);
        expect(entries[0].supplier_name).toBe('サンリード㈱');
    });
});

describe('carryOverReplacedFields', () => {
    it('仕入先・日付・税込・数量が同じ消える行から 要素・並び順・元の残高 を引き継ぐ', () => {
        const replaced = [
            { id: 1, supplier_name: 'A', entry_date: '2022-06-30', amount_incl_tax: 100, quantity: 1, cost_element: '材料費', sort_order: 40, source_balance: 100 },
            { id: 2, supplier_name: 'A', entry_date: '2022-06-30', amount_incl_tax: 100, quantity: 1, cost_element: '経費', sort_order: 41, source_balance: 200 },
        ];
        const { entries, carried } = carryOverReplacedFields([
            { supplier_name: 'A', entry_date: '2022-06-30', amount_incl_tax: 100, quantity: 1, cost_element: null, sort_order: 1, source_balance: null },
            { supplier_name: 'A', entry_date: '2022-06-30', amount_incl_tax: 100, quantity: 1, cost_element: null, sort_order: 2, source_balance: null },
            { supplier_name: 'A', entry_date: '2022-07-01', amount_incl_tax: 50, quantity: 1, cost_element: null, sort_order: 3, source_balance: null },
        ], replaced);
        expect(carried).toBe(2);
        expect(entries.map((e) => [e.cost_element, e.sort_order, e.source_balance])).toEqual([
            ['材料費', 40, 100], ['経費', 41, 200], [null, 3, null],
        ]);
    });
});
