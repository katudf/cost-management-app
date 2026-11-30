import { describe, it, expect } from 'vitest';
import layoutData from '../layout_react.json';
import { reportLayout, SITE_ROWS, ALLOWANCE_ROW, DAILY_TOTAL_ROW } from './excelExportUtils';

// 就労日報 Excel のテンプレートに「出発時間（早出の時のみ記入）」の行を差し込んだレイアウト
// （docs/specs/early-overtime-travel.md 決定 #15）。行番号は 1 始まり、SITE_ROWS などは 0 始まり。
const value = (key) => reportLayout.cells[key]?.value ?? null;
const hasMerge = (minRow, maxRow, minCol, maxCol) => reportLayout.mergedCells.some(m =>
    m.minRow === minRow && m.maxRow === maxRow && m.minCol === minCol && m.maxCol === maxCol);

describe('就労日報 Excel のレイアウト（出発時間の行を差し込んだもの）', () => {
    it('行が 1 つ増える', () => {
        expect(reportLayout.rows).toBe(layoutData.rows + 1);
    });

    it('現場①は 現場名・出発時間・時間・作業内容 の 4 行で、縦書きの見出しが 4 行を結合する', () => {
        expect(value('A4')).toBe('現場①');
        expect(value('B4')).toBe('現場名');
        expect(value('B5')).toContain('出発時間');
        expect(value('B6')).toBe('時間');
        expect(value('B7')).toBe('作業内容');
        expect(hasMerge(4, 7, 1, 1)).toBe(true);
        // 出発時間の行も、見出し（B:C）と日付ごとの 2 列（D:E）を結合する
        expect(hasMerge(5, 5, 2, 3)).toBe(true);
        expect(hasMerge(5, 5, 4, 5)).toBe(true);
    });

    it('現場②③・協力会社・作業手当・備考は 1 行ずつ下がる', () => {
        expect(value('A8')).toBe('現場②');
        expect(value('A11')).toBe('現場③');
        expect(value('A14')).toBe('協力会社');
        expect(value('A17')).toBe('使用材料');
        expect(value('A20')).toBe('作業手当\n時間(H)');
        expect(value('A21')).toBe('備考');
        expect(hasMerge(8, 10, 1, 1)).toBe(true);
    });

    it('書き込み先の行（0 始まり）がテンプレートの見出しと合う', () => {
        expect(value(`B${SITE_ROWS[0].name + 1}`)).toBe('現場名');
        expect(value(`B${SITE_ROWS[0].departure + 1}`)).toContain('出発時間');
        expect(value(`B${SITE_ROWS[0].time + 1}`)).toBe('時間');
        expect(value(`B${SITE_ROWS[0].content + 1}`)).toBe('作業内容');
        [1, 2].forEach(g => {
            expect(value(`B${SITE_ROWS[g].name + 1}`)).toBe('現場名');
            expect(value(`B${SITE_ROWS[g].time + 1}`)).toBe('時間');
            expect(value(`B${SITE_ROWS[g].content + 1}`)).toBe('作業内容');
        });
        expect(value(`A${ALLOWANCE_ROW + 1}`)).toBe('作業手当\n時間(H)');
        expect(value(`A${DAILY_TOTAL_ROW + 1}`)).toBe('備考');
    });

    it('元のテンプレートは書き換えない', () => {
        expect(layoutData.cells.B5.value).toBe('時間');
    });
});
