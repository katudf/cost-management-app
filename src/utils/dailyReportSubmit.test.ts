import { describe, it, expect } from 'vitest';
import { calculateWorkHours } from './workTimeUtils';
import { calculateTasksWithHours } from './dailyReportCalc';
import {
    slotKey,
    validateDailyReport,
    buildRecordOps,
    buildSubcontractorOps,
    buildInsertedIdMap,
    applySaveResultToTasks,
    hasVanishedCachedRecord,
} from './dailyReportSubmit';

const DATE = '2026-12-01';
const OFF = { active: false };

const slot = (slot_id: string, extra: Record<string, unknown> = {}) => ({
    slot_id, record_id: null as string | number | null, start_time: '', end_time: '', is_overnight: false, ...extra,
});
const task = (id: number, time_slots: ReturnType<typeof slot>[], extra: Record<string, unknown> = {}) => ({
    id, name: `作業${id}`, time_slots, deleted_record_ids: [] as Array<string | number>, today_note: '', work_allowance: false,
    saved_progress: undefined as unknown, ...extra,
});

/** WorkerApp と同じく、同じ tasks から計算結果を作って渡す */
const build = (tasks: ReturnType<typeof task>[], dailyRecords: Parameters<typeof buildRecordOps>[0]['dailyRecords'] = [], selectedProjectId = 1) =>
    buildRecordOps({
        tasks,
        tasksWithCalculation: calculateTasksWithHours(tasks, DATE, undefined, OFF),
        dailyRecords,
        selectedProjectId,
        projects: [{ id: 1 }, { id: 2, work_start_allowed_time: '07:00:00' }],
        targetDate: DATE,
        breakDurations: undefined,
        earlyRuleActive: false,
    });

describe('buildRecordOps（この現場の入力）', () => {
    it('空にした既存の枠は削除に回し、時間数だけの行は空でも残す', () => {
        const ops = build([task(1, [
            slot('a', { record_id: 11 }),
            slot('b', { record_id: 12, hours_only: true }),
        ], { deleted_record_ids: [10] })]);
        expect(ops.deleteIds).toEqual([10, 11]);
        expect([...ops.clearedSlotKeys]).toEqual([slotKey(1, 'a')]);
        expect(ops.updateOps).toEqual([]);
        expect(ops.insertPayloads).toEqual([]);
    });

    it('時刻のある枠は、保存済みなら更新（追加し直し用の内容付き）、未保存なら追加。メモは1枠目だけ', () => {
        const ops = build([task(1, [
            slot('a', { record_id: 11, start_time: '08:00', end_time: '12:00' }),
            slot('b', { start_time: '13:00', end_time: '17:00' }),
        ], { today_note: 'メモ', work_allowance: true })]);
        const hoursA = calculateWorkHours('08:00', '12:00', DATE, false).netWorkHours;
        expect(ops.updateOps).toEqual([{
            id: 11,
            data: { hours: hoursA, overtime_hours: 0, start_time: '08:00', end_time: '12:00', note: 'メモ', work_allowance: true },
            fallback_insert: { hours: hoursA, overtime_hours: 0, start_time: '08:00', end_time: '12:00', note: 'メモ', work_allowance: true, project_task_id: 1 },
        }]);
        expect(ops.insertPayloads).toHaveLength(1);
        expect(ops.insertPayloads[0]).toMatchObject({ note: '', project_task_id: 1, start_time: '13:00' });
        expect(ops.insertSlotKeys).toEqual([slotKey(1, 'b')]);
        expect(ops.updateSlotKeys.get(11)).toBe(slotKey(1, 'a'));
    });

    it('片方だけの枠は送らない（検証で止まる前提）', () => {
        const ops = build([task(1, [slot('a', { start_time: '08:00' })])]);
        expect(ops.insertPayloads).toEqual([]);
        expect(ops.deleteIds).toEqual([]);
    });
});

describe('buildRecordOps（同じ日の他の現場）', () => {
    it('時刻付きの記録は今の休憩で計算し直して更新に回す。この現場の行と削除予定の行は除く', () => {
        const ops = build(
            [task(1, [slot('a', { record_id: 11 })])],
            [
                { id: 11, project_id: 2, start_time: '17:00:00', end_time: '20:00:00' }, // 削除予定と同じ id
                { id: 21, project_id: 2, start_time: '06:00:00', end_time: '12:00:00' },
                { id: 31, project_id: 1, start_time: '08:00:00', end_time: '12:00:00' }, // この現場
            ],
        );
        const calc = calculateWorkHours('06:00', '12:00', DATE, false, undefined, { active: false, allowedStart: '07:00' });
        expect(ops.updateOps).toEqual([{ id: 21, data: { hours: calc.netWorkHours, overtime_hours: calc.overtimeHours } }]);
        const late11 = calculateWorkHours('17:00', '20:00', DATE, false).lateOvertimeHours;
        expect(ops.otherProjectOvertimeTotals.get('2')).toBeCloseTo(late11 + calc.lateOvertimeHours, 10);
        expect(ops.otherProjectOvertimeTotals.has('1')).toBe(false);
    });

    it('時間数だけの行は、保存済みの時間外のうち承認が要る分だけ数え、更新には回さない', () => {
        const ops = build([], [{ id: 41, project_id: 3, start_time: null, end_time: null, overtime_hours: 2, early_overtime_hours: 0.5 }]);
        expect(ops.otherProjectOvertimeTotals.get('3')).toBe(1.5);
        expect(ops.updateOps).toEqual([]);
    });
});

describe('buildSubcontractorOps', () => {
    it('会社名の無い行は送らず、temp- の行は client_id にして追加に回す', () => {
        expect(buildSubcontractorOps([
            { id: 'temp-uuid-1', company_name: '山田塗装', worker_count: 2 },
            { id: 5, company_name: '佐藤組', worker_count: 1 },
            { id: 'temp-uuid-2', company_name: '', worker_count: 1 },
        ])).toEqual({
            subcontractorUpdates: [{ id: 5, company_name: '佐藤組', worker_count: 1 }],
            subInsertPayloads: [{ client_id: 'uuid-1', company_name: '山田塗装', worker_count: 2 }],
        });
    });
});

describe('validateDailyReport', () => {
    const run = (tasks: ReturnType<typeof task>[], extra: Partial<Parameters<typeof validateDailyReport>[0]> = {}) => validateDailyReport({
        tasks,
        tasksWithCalculation: calculateTasksWithHours(tasks, DATE, undefined, OFF),
        subcontractors: [],
        showDepartureField: false,
        departureInput: '',
        thisFirstStart: null,
        ...extra,
    });

    it('問題なければ空', () => {
        expect(run([task(1, [slot('a', { start_time: '08:00', end_time: '17:00' })])])).toEqual([]);
    });

    it('時刻が片方だけ・開始と終了が同じ', () => {
        expect(run([task(1, [slot('a', { start_time: '08:00' }), slot('b', { start_time: '09:00', end_time: '09:00' })])])).toEqual([
            '「作業1」の作業時間が片方しか入力されていません。',
            '「作業1」の開始時刻と終了時刻が同じです。',
        ]);
    });

    it('実働 16.0h は通り、16h を超えると止まる', () => {
        // 休憩をすべて 0 にして実働 = 時間の差にする
        const t16 = [task(1, [slot('a', { start_time: '06:00', end_time: '22:00' })])];
        const t17 = [task(1, [slot('a', { start_time: '06:00', end_time: '22:01' })])];
        const calc = (tasks: typeof t16) => calculateTasksWithHours(tasks, DATE, [0, 0, 0], OFF);
        expect(run(t16, { tasksWithCalculation: calc(t16) })).toEqual([]);
        expect(run(t17, { tasksWithCalculation: calc(t17) })).toEqual(['「作業1」の実働時間が16時間を超えています。入力内容を確認してください。']);
    });

    it('時間数だけの行は 16h を超えていても止めない', () => {
        const tasks = [task(1, [slot('a', { record_id: 1, hours_only: true, saved_hours: 20 })])];
        expect(run(tasks)).toEqual([]);
    });

    it('協力業者の人数が 0・小数なら止める（会社名の無い行は見ない）', () => {
        const msg = '協力業者の人数は1以上の整数を入力してください。';
        expect(run([], { subcontractors: [{ id: 1, company_name: 'A', worker_count: 0 }] })).toEqual([msg]);
        expect(run([], { subcontractors: [{ id: 1, company_name: 'A', worker_count: 1.5 }] })).toEqual([msg]);
        expect(run([], { subcontractors: [{ id: 1, company_name: '', worker_count: 0 }] })).toEqual([]);
        expect(run([], { subcontractors: [{ id: 1, company_name: 'A', worker_count: 2 }] })).toEqual([]);
    });

    it('会社出発時間: 作業時間が無い・作業開始より後なら止める', () => {
        expect(run([], { showDepartureField: true, departureInput: '06:00', thisFirstStart: null }))
            .toEqual(['会社出発時間を入れるときは、この現場の作業時間も入力してください。']);
        expect(run([], { showDepartureField: true, departureInput: '08:00', thisFirstStart: '08:00' }))
            .toEqual(['会社出発時間は、この現場の作業開始（08:00）より前にしてください。']);
        expect(run([], { showDepartureField: true, departureInput: '06:30', thisFirstStart: '08:00' })).toEqual([]);
        expect(run([], { showDepartureField: false, departureInput: '09:00', thisFirstStart: '08:00' })).toEqual([]);
    });
});

describe('保存結果の書き戻し', () => {
    it('buildInsertedIdMap: 追加の id を順に書き戻し、追加し直した行は新しい id に差し替える', () => {
        const map = buildInsertedIdMap([101, 102], ['1:a', '1:b'], [{ old_id: 11, new_id: 111 }, { old_id: 99, new_id: 999 }], new Map([[11, '1:c']]));
        expect([...map]).toEqual([['1:a', 101], ['1:b', 102], ['1:c', 111]]);
    });

    it('applySaveResultToTasks: 送った作業項目だけ、id・削除予定・進捗・キャッシュの印を更新する', () => {
        const tasks = [
            task(1, [
                slot('a', { from_cache: true, record_id: 5, start_time: '08:00', end_time: '12:00' }),
                slot('b', { start_time: '13:00', end_time: '17:00' }),
                slot('c', { record_id: 6 }),
            ], { deleted_record_ids: [4], saved_progress: 10 }),
            task(2, [slot('d', { from_cache: true })], { deleted_record_ids: [7] }),
        ];
        const next = applySaveResultToTasks(tasks, {
            savedTaskIds: new Set([1]),
            insertedIdByKey: new Map([['1:b', 201]]),
            clearedSlotKeys: new Set(['1:c']),
            sentProgress: new Map([[1, 40]]),
        });
        expect(next[0].deleted_record_ids).toEqual([]);
        expect(next[0].saved_progress).toBe(40);
        expect(next[0].time_slots[0]).not.toHaveProperty('from_cache');
        expect(next[0].time_slots[0].record_id).toBe(5);
        expect(next[0].time_slots[1].record_id).toBe(201);
        expect(next[0].time_slots[2].record_id).toBeNull();
        expect(next[1]).toBe(tasks[1]);
    });

    it('applySaveResultToTasks: 進捗を送っていない作業項目の saved_progress は変えない', () => {
        const tasks = [task(1, [slot('a')], { saved_progress: 10 })];
        const next = applySaveResultToTasks(tasks, { savedTaskIds: new Set([1]), insertedIdByKey: new Map(), clearedSlotKeys: new Set(), sentProgress: new Map() });
        expect(next[0].saved_progress).toBe(10);
    });
});

describe('hasVanishedCachedRecord', () => {
    it('キャッシュから読んだ行がサーバーに無ければ true（id は文字列でそろえる）', () => {
        const tasks = [{ time_slots: [{ from_cache: true, record_id: 5 }, { record_id: 6 }] }];
        expect(hasVanishedCachedRecord(tasks, [{ id: '5' }])).toBe(false);
        expect(hasVanishedCachedRecord(tasks, [{ id: 6 }])).toBe(true);
        // キャッシュから読んでいない行は見ない
        expect(hasVanishedCachedRecord([{ time_slots: [{ record_id: 6 }] }], [])).toBe(false);
    });
});
