import { describe, it, expect } from 'vitest';
import * as xlsx from 'xlsx-js-style';
import { buildPaidLeaveLedgerWorkbook, ledgerSheetNames, paidLeaveLedgerFileName } from './paidLeaveLedgerExport';
import { ledgerTakenText } from './paidLeaveLedger';

const period = (over = {}) => ({
    grantId: 1, grantDate: '2026-04-01', periodEnd: '2027-03-31', expiresOn: '2028-03-31', source: 'auto',
    grantedDays: 12, adjustedDays: 0, totalDays: 12, preSystemTakenDays: 0,
    taken: [{ date: '2026-12-19', part: 'full', days: 1 }, { date: '2027-01-05', part: 'am', days: 0.5 }],
    takenDays: 1.5, plannedDays: 0, remainingDays: 10.5, state: 'active', expiredDays: 0, resignedDays: 0, obligationTarget: true,
    overlapsOther: false, ...over,
});
const ledger = (name, periods) => ({ workerId: 1, name, hireDate: '2025-10-01', employmentType: 'regular', resignationDate: null, periods });

describe('管理簿の Excel', () => {
    it('取得日のセル', () => {
        expect(ledgerTakenText(period({ preSystemTakenDays: 2 }))).toBe('使い始める前に 2 日\n2026/12/19（土）終日\n2027/01/05（火）午前');
    });

    it('シート名は使えない記号を除き、同じ名前には番号を付ける', () => {
        expect(ledgerSheetNames(['田中 太郎', '田中 太郎', 'a/b:c', ''])).toEqual(['田中 太郎', '田中 太郎(2)', 'abc', '社員']);
        expect(ledgerSheetNames(["'山田'", 'History', 'abc', 'ABC'])).toEqual(['山田', 'History_', 'abc', 'ABC(2)']);
    });

    it('1 人 1 シートで、基準日ごとの行が入る', () => {
        const bytes = buildPaidLeaveLedgerWorkbook(
            [ledger('田中 太郎', [period(), period({ grantId: 2, adjustedDays: -0.5, overlapsOther: true })]), ledger('鈴木 一郎', [])],
            { exportedAt: '2026/12/16', yearLabel: 'すべての付与' },
        );
        const wb = xlsx.read(bytes, { type: 'array' });
        expect(wb.SheetNames).toEqual(['田中 太郎', '鈴木 一郎']);
        const rows = xlsx.utils.sheet_to_json(wb.Sheets['田中 太郎'], { header: 1, defval: '' });
        expect(rows[0][0]).toBe('年次有給休暇管理簿　田中 太郎');
        // 付与日数・修正・取得日数・残日数は数値で入れる（Excel で計算できるように）
        expect(rows[4].slice(0, 9)).toEqual(['2026/04/01（水）', '2027/03/31（水）', '2028/03/31（金）', '自動の案', 12, '', 1.5,
            '2026/12/19（土）終日\n2027/01/05（火）午前', 10.5]);
        expect(rows[5][3]).toBe('自動の案\n※ ほかの付与と期間が重なり、同じ取得日が両方に出ます');
        expect(rows[5][5]).toBe(-0.5);
        expect(xlsx.utils.sheet_to_json(wb.Sheets['鈴木 一郎'], { header: 1 })[4][0]).toBe('付与の記録がありません');
    });

    it('ファイル名', () => {
        expect(paidLeaveLedgerFileName(2026)).toBe('年次有給休暇管理簿_2026.xlsx');
        expect(paidLeaveLedgerFileName(null)).toBe('年次有給休暇管理簿_全期間.xlsx');
    });
});
