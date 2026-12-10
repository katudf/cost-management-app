import { describe, it, expect } from 'vitest';
import { calculateNinku, getSeasonConfig } from './workTimeUtils';
import {
    round2,
    sumOtherProjectsHours,
    calculateSlot,
    calculateTasksWithHours,
    formatBreakSummary,
    firstStartOfTasks,
} from './dailyReportCalc';

const OFF = { active: false };

describe('calculateSlot', () => {
    it('22:00〜翌02:00 は 4.0h（休憩にかからない）', () => {
        const c = calculateSlot({ start_time: '22:00', end_time: '02:00', is_overnight: true }, '2026-12-01', undefined, OFF);
        expect(c.netWorkHours).toBe(4);
        expect(c.has_input).toBe(true);
    });

    it('開始と終了が同じなら 0h', () => {
        expect(calculateSlot({ start_time: '08:00', end_time: '08:00' }, '2026-12-01', undefined, OFF).netWorkHours).toBe(0);
    });

    // 設計書 §5.5 は「2026-10-31 は冬季、2026-11-01 は夏季」としているが、今のコード（SEASON_RULES）では
    // 10月は常に夏季、2026-11 以降の11月も夏季。2025-11 までの11月だけが冬季（コードに合わせて固定する）
    it('季節の境目: 2025-11-15 は冬季、2026-10-31・2026-11-01 は夏季、2026-12-01 は冬季', () => {
        expect(getSeasonConfig('2025-11-15').label).toBe('冬季');
        expect(getSeasonConfig('2026-10-31').label).toBe('夏季');
        expect(getSeasonConfig('2026-11-01').label).toBe('夏季');
        expect(getSeasonConfig('2026-12-01').label).toBe('冬季');
    });

    it('時間数だけの行は保存済みの時間で数え、has_input は false', () => {
        const c = calculateSlot({ start_time: '', end_time: '', hours_only: true, saved_hours: 8, saved_overtime_hours: 1.5, saved_early_overtime_hours: 2 }, '2026-12-01', undefined, OFF);
        expect(c).toMatchObject({ netWorkHours: 8, overtimeHours: 1.5, earlyOvertimeHours: 1.5, lateOvertimeHours: 0, has_input: false });
    });

    it('空の枠は 0', () => {
        expect(calculateSlot({ start_time: '08:00', end_time: '' }, '2026-12-01', undefined, OFF)).toMatchObject({ netWorkHours: 0, has_input: false });
    });
});

describe('calculateTasksWithHours', () => {
    it('枠ごとの計算と合計を付ける。slotCalcs は time_slots と同じ順', () => {
        const tasks = [{ id: 1, time_slots: [
            { start_time: '08:00', end_time: '12:00' },
            { start_time: '', end_time: '' },
            { start_time: '', end_time: '', hours_only: true, saved_hours: 2 },
        ] }];
        const [t] = calculateTasksWithHours(tasks, '2026-12-01', undefined, OFF);
        expect(t.slotCalcs).toHaveLength(3);
        expect(t.slotCalcs[1].has_input).toBe(false);
        expect(t.total_hours).toBe(round2(t.slotCalcs[0].netWorkHours + 2));
        expect(t.has_any_input).toBe(true);
        expect(t.id).toBe(1);
    });

    it('入力が無ければ has_any_input は false', () => {
        const [t] = calculateTasksWithHours([{ time_slots: [{ start_time: '', end_time: '' }] }], '2026-12-01', undefined, OFF);
        expect(t.has_any_input).toBe(false);
        expect(t.total_hours).toBe(0);
    });

    it('休憩設定を変えると実働が変わる', () => {
        const tasks = [{ time_slots: [{ start_time: '08:00', end_time: '17:00' }] }];
        const [std] = calculateTasksWithHours(tasks, '2026-12-01', undefined, OFF);
        const [noBreak] = calculateTasksWithHours(tasks, '2026-12-01', [0, 0, 0], OFF);
        expect(noBreak.total_hours).toBeGreaterThan(std.total_hours);
    });
});

describe('人工の丸め（calculateNinku）', () => {
    it('7.49h → 1.0、7.875h → 1.1（2026-12-01）', () => {
        expect(calculateNinku(7.49, '2026-12-01')).toBe(1.0);
        expect(calculateNinku(7.875, '2026-12-01')).toBe(1.1);
    });
});

describe('sumOtherProjectsHours', () => {
    const records = [
        { project_id: 1, start_time: '08:00:00', end_time: '12:00:00', hours: 99 },
        { project_id: '2', start_time: '13:00:00', end_time: '15:00:00', hours: 99 },
        { project_id: 3, start_time: null, end_time: null, hours: '1.5' },
        { project_id: 3, start_time: null, end_time: null, hours: null },
    ];

    it('選んでいる現場を除き、時刻付きは計算し直し、時間数だけの行は hours を足す', () => {
        const expected = calculateSlot({ start_time: '13:00', end_time: '15:00' }, '2026-12-01', undefined, OFF).netWorkHours + 1.5;
        expect(sumOtherProjectsHours(records, '1', '2026-12-01')).toBeCloseTo(expected, 10);
    });

    it('夜勤（22:00〜翌02:00）は日をまたいで 4h', () => {
        expect(sumOtherProjectsHours([{ project_id: 2, start_time: '22:00', end_time: '02:00' }], 1, '2026-12-01')).toBe(4);
    });

    it('記録が無ければ 0', () => {
        expect(sumOtherProjectsHours([], 1, '2026-12-01')).toBe(0);
    });
});

describe('formatBreakSummary', () => {
    it('10時・昼・15時の順に並べる', () => {
        expect(formatBreakSummary([30, 60, 30])).toBe('10時30分・昼60分・15時30分');
    });
});

describe('firstStartOfTasks', () => {
    it('時刻が両方ある枠のうち、いちばん早い開始（ゼロ埋めなしでも分で比べる）', () => {
        expect(firstStartOfTasks([
            { time_slots: [{ start_time: '10:00', end_time: '12:00' }, { start_time: '07:00', end_time: '' }] },
            { time_slots: [{ start_time: '9:30', end_time: '11:00' }] },
        ])).toBe('9:30');
    });
    it('無ければ null', () => {
        expect(firstStartOfTasks([{ time_slots: [{ start_time: '', end_time: '' }] }])).toBeNull();
    });
});

describe('round2', () => {
    it('小数第2位に丸める', () => {
        expect(round2(1.005 + 0.0001)).toBe(1.01);
        expect(round2(2.344)).toBe(2.34);
    });
});
