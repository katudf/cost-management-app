import { describe, it, expect } from 'vitest';
import * as xlsx from 'xlsx-js-style';
import { createWorkerReportSheet, DAILY_TOTAL_ROW } from './excelExportUtils';

// 就労日報 Excel の備考（日計）に休憩変更を添える。印刷・PDF と同じ buildBreakNotes を使う
const DAYS = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];
const rec = (date, start, end, hours) => ({
    date, project_id: 1, start_time: start, end_time: end, hours, ProjectTasks: { projectId: 1, name: '塗装' },
});
const cellAt = (ws, dayIndex) => ws[xlsx.utils.encode_cell({ r: DAILY_TOTAL_ROW, c: 3 + dayIndex * 2 })];

describe('就労日報 Excel の備考に休憩変更を添える', () => {
    const { ws } = createWorkerReportSheet('佐藤', DAYS, [
        rec(DAYS[0], '08:00:00', '17:30:00', 8.5),
        rec(DAYS[1], '08:00:00', '17:30:00', 7.5),
        rec(DAYS[2], '13:00:00', '17:30:00', 4),
    ], [{ id: 1, siteName: '現場A' }], [], [], [], [], [], [], [
        { date: DAYS[0], break_durations: [0, 30, 30] },
        { date: DAYS[1], break_durations: [30, 60, 30] },
        { date: DAYS[2], break_durations: [0, 60, 30] },
        { date: DAYS[3], break_durations: [0, 0, 0] },
    ]);

    it('時間に効いた休憩変更を日計の下に出し、文字を少し小さくする', () => {
        expect(cellAt(ws, 0).v).toBe('8.5h (1.1人工)\n休憩変更：10時なし・昼30分');
        expect(cellAt(ws, 0).s.font.sz).toBe(9);
        expect(cellAt(ws, 0).s.alignment.wrapText).toBe(true);
    });

    it('標準どおりの日・作業時刻と重ならない変更・作業のない日は出さない', () => {
        expect(cellAt(ws, 1).v).toBe('7.5h (1人工)');
        expect(cellAt(ws, 2).v).toBe('4.0h (0.5人工)');
        expect(cellAt(ws, 3)?.v ?? '').toBe('');
    });
});
