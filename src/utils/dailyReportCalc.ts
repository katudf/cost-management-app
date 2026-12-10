/**
 * 作業員画面（WorkerApp）の時間の計算。
 *
 * もともと WorkerApp.jsx の中（useMemo と描画の途中）に書かれていたものを、
 * React に依存しない純粋関数として切り出した（docs/specs/worker-daily-report-refactor.md §5.1、フェーズ1）。
 * 動きは切り出す前と同じにしてある。
 */
import { calculateWorkHours, formatTimeDisplay, inferOvernight, toMinutes, type EarlyRuleOptions, type WorkHoursResult } from './workTimeUtils';

/** 小数第2位に丸める（日報の時間の合計で使う） */
export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** 同じ日の他の現場の記録（TaskRecords の行。使う列だけ） */
export interface DailyRecordRow {
    id?: string | number;
    project_id: string | number;
    start_time?: string | null;
    end_time?: string | null;
    hours?: number | string | null;
    [key: string]: unknown;
}

/**
 * 同じ日に別の現場で記録した作業時間の合計。
 * 時刻のある行は今の休憩設定で計算し直し、時刻の無い行（時間数だけ）は保存済みの hours を足す。
 * netWorkHours / hours は残業を含むため、残業は足さない。
 */
export const sumOtherProjectsHours = (
    records: DailyRecordRow[],
    projectId: string | number | null | undefined,
    date: string,
    breakDurations?: number[]
): number => records
    .filter(r => String(r.project_id) !== String(projectId))
    .reduce((s, r) => {
        if (r.start_time && r.end_time) {
            const startTime = formatTimeDisplay(r.start_time);
            const endTime = formatTimeDisplay(r.end_time);
            return s + calculateWorkHours(startTime, endTime, date, inferOvernight(startTime, endTime), breakDurations).netWorkHours;
        }
        return s + (Number(r.hours) || 0);
    }, 0);

/** 時間枠1つの計算結果。入力欄に時刻があるときだけ has_input が true */
export type SlotCalc = WorkHoursResult & { has_input: boolean };

const ZERO_SLOT: SlotCalc = { netWorkHours: 0, overtimeHours: 0, earlyOvertimeHours: 0, earlyUnapprovedHours: 0, lateOvertimeHours: 0, regularHours: 0, breakMinutes: 0, grossMinutes: 0, has_input: false };

/** 計算に使う時間枠の列 */
export interface CalcSlot {
    start_time?: string;
    end_time?: string;
    is_overnight?: boolean;
    hours_only?: boolean;
    saved_hours?: number | null;
    saved_overtime_hours?: number | null;
    saved_early_overtime_hours?: number | null;
    [key: string]: unknown;
}

/** 時間枠1つを計算する */
export const calculateSlot = (
    slot: CalcSlot, date: string, breakDurations: number[] | undefined, earlyRule: EarlyRuleOptions
): SlotCalc => {
    if (slot.start_time && slot.end_time) {
        const c = calculateWorkHours(slot.start_time, slot.end_time, date, slot.is_overnight, breakDurations, earlyRule);
        return { ...c, has_input: true };
    }
    // 管理者が時間数だけで入れた行は、保存済みの時間数で数える（入力欄は空なので has_input は false のまま。
    // 送信ではこの行を消さず、書き換えもしない）
    if (slot.hours_only && !slot.start_time && !slot.end_time && slot.saved_hours != null) {
        const overtime = Number(slot.saved_overtime_hours) || 0;
        const early = Math.min(overtime, Number(slot.saved_early_overtime_hours) || 0);
        return { netWorkHours: Number(slot.saved_hours) || 0, overtimeHours: overtime, earlyOvertimeHours: early, earlyUnapprovedHours: 0, lateOvertimeHours: Math.round((overtime - early) * 100) / 100, regularHours: 0, breakMinutes: 0, grossMinutes: 0, has_input: false };
    }
    return { ...ZERO_SLOT };
};

/** 作業項目ごとの計算結果（元の作業項目に足して返す） */
export interface TaskCalcFields {
    slotCalcs: SlotCalc[];
    total_hours: number;
    total_overtime: number;
    /** 承認不要の早出 */
    total_early: number;
    /** 職長の承認が要る時間外（終業後の残業 + 条件外の早出） */
    total_late: number;
    total_early_unapproved: number;
    total_break: number;
    has_any_input: boolean;
}

/**
 * 作業項目ごとに、時間枠を計算して合計を付ける（WorkerApp の tasksWithCalculation）。
 * slotCalcs[j] は time_slots[j] に対応する（送信の組み立てがこの添字の対応に頼っている）。
 */
export const calculateTasksWithHours = <T extends { time_slots: CalcSlot[] }>(
    tasks: T[], date: string, breakDurations: number[] | undefined, earlyRule: EarlyRuleOptions
): Array<T & TaskCalcFields> => tasks.map(t => {
    const slotCalcs = t.time_slots.map(slot => calculateSlot(slot, date, breakDurations, earlyRule));
    const total_hours = slotCalcs.reduce((s, c) => s + c.netWorkHours, 0);
    const total_overtime = slotCalcs.reduce((s, c) => s + c.overtimeHours, 0);
    const total_early = slotCalcs.reduce((s, c) => s + c.earlyOvertimeHours, 0);
    const total_late = slotCalcs.reduce((s, c) => s + c.lateOvertimeHours, 0);
    const total_early_unapproved = slotCalcs.reduce((s, c) => s + (c.earlyUnapprovedHours || 0), 0);
    const total_break = slotCalcs.reduce((s, c) => s + c.breakMinutes, 0);
    const has_any_input = slotCalcs.some(c => c.has_input);
    return {
        ...t, slotCalcs,
        total_hours: round2(total_hours),
        total_overtime: round2(total_overtime),
        total_early: round2(total_early),
        total_late: round2(total_late),
        total_early_unapproved: round2(total_early_unapproved),
        total_break,
        has_any_input,
    };
});

/** 休憩の表示名（10時・昼・15時の順） */
const BREAK_LABELS = ['10時', '昼', '15時'];

/** 送信完了の表示に出す休憩の要約（例: "10時30分・昼60分・15時30分"） */
export const formatBreakSummary = (durations: number[]): string =>
    durations.map((duration, index) => `${BREAK_LABELS[index]}${duration}分`).join('・');

/**
 * この現場の入力のうち、いちばん早い開始時刻（時刻が両方ある枠だけ）。無ければ null。
 * 会社出発時間の欄を出すか（現場①か）の判定に使う。
 */
export const firstStartOfTasks = (
    tasks: Array<{ time_slots: CalcSlot[] }>
): string | null => tasks.reduce<string | null>((first, t) => t.time_slots.reduce<string | null>((f, slot) => {
    if (!slot.start_time || !slot.end_time) return f;
    return f === null || (toMinutes(slot.start_time) as number) < (toMinutes(f) as number) ? slot.start_time : f;
}, first), null);
