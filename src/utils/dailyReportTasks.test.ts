import { describe, it, expect } from 'vitest';
import {
    newEmptySlot,
    mapRecordsToTasks,
    updateSlotFieldInTasks,
    addSlotToTasks,
    removeSlotFromTasks,
    moveTask,
    matchCopiedTaskIds,
    applyCopiedRecords,
    buildNewTask,
    nextTaskOrder,
    clearTaskInputs,
    type WorkerTask,
} from './dailyReportTasks';

const NOW = 1733000000000;

const task = (id: number, slots: WorkerTask['time_slots'], extra: Partial<WorkerTask> = {}): WorkerTask => ({
    id, name: `作業${id}`, time_slots: slots, deleted_record_ids: [], today_note: '', work_allowance: false, ...extra,
});

describe('mapRecordsToTasks', () => {
    const taskRows = [
        { id: 1, name: '下塗り', target_hours: 10, progress_percentage: 30 },
        { id: 2, name: null, target_hours: null, progress_percentage: null },
    ];

    it('記録を時間枠にし、時刻は HH:MM にする。夜勤は翌日フラグを付ける', () => {
        const rows = [
            { id: 11, project_task_id: 1, start_time: '08:00:00', end_time: '17:00:00', hours: 7.5, note: 'メモ', work_allowance: true },
            { id: 12, project_task_id: 1, start_time: '22:00:00', end_time: '02:00:00', hours: 4 },
        ];
        const [t1] = mapRecordsToTasks(taskRows, rows, { now: NOW });
        expect(t1.time_slots).toEqual([
            { slot_id: 'existing-11', record_id: 11, start_time: '08:00', end_time: '17:00', is_overnight: false, hours_only: false },
            { slot_id: 'existing-12', record_id: 12, start_time: '22:00', end_time: '02:00', is_overnight: true, hours_only: false },
        ]);
        expect(t1.today_note).toBe('メモ');
        expect(t1.work_allowance).toBe(true);
        expect(t1.saved_progress).toBe(30);
    });

    it('記録の無い作業項目は空の枠を1つ持つ。名前・目標・進捗の空は既定値にする', () => {
        const [, t2] = mapRecordsToTasks(taskRows, [], { now: NOW });
        expect(t2).toEqual({
            id: 2, name: '', target_hours: 0, progress_percentage: 0, saved_progress: null,
            time_slots: [{ slot_id: `new-${NOW}-2`, record_id: null, start_time: '', end_time: '', is_overnight: false }],
            deleted_record_ids: [], today_note: '', work_allowance: false,
        });
    });

    it('時間数だけの行は保存済みの時間・時間外・早出を持つ', () => {
        const rows = [{ id: 13, project_task_id: 1, start_time: null, end_time: null, hours: '8', overtime_hours: '1.5', early_overtime_hours: 0.5 }];
        const [t1] = mapRecordsToTasks(taskRows, rows, { now: NOW });
        expect(t1.time_slots[0]).toMatchObject({
            record_id: 13, start_time: '', end_time: '', hours_only: true,
            saved_hours: 8, saved_overtime_hours: 1.5, saved_early_overtime_hours: 0.5,
        });
    });

    it('キャッシュから読んだ行には from_cache を付ける', () => {
        const rows = [{ id: 11, project_task_id: 1, start_time: '08:00', end_time: '17:00' }];
        expect(mapRecordsToTasks(taskRows, rows, { now: NOW, fromCache: true })[0].time_slots[0].from_cache).toBe(true);
        expect(mapRecordsToTasks(taskRows, rows, { now: NOW })[0].time_slots[0]).not.toHaveProperty('from_cache');
    });

    it('今は order を持たせない（P4-2。直すのはフェーズ4）', () => {
        const [t1] = mapRecordsToTasks([{ id: 1, name: 'a', order: 5 }], [], { now: NOW });
        expect(t1).not.toHaveProperty('order');
    });

    it('作業項目が null なら空配列', () => {
        expect(mapRecordsToTasks(null, null, { now: NOW })).toEqual([]);
    });
});

describe('時間枠の編集', () => {
    const base = [task(1, [{ ...newEmptySlot('s1'), record_id: 11, start_time: '08:00', end_time: '17:00' }]), task(2, [newEmptySlot('s2')])];

    it('updateSlotFieldInTasks: 時刻を変えたら翌日フラグを付け直す', () => {
        const next = updateSlotFieldInTasks(base, 1, 's1', 'end_time', '02:00');
        expect(next[0].time_slots[0]).toMatchObject({ end_time: '02:00', is_overnight: true });
        expect(next[1]).toBe(base[1]);
        expect(base[0].time_slots[0].end_time).toBe('17:00');
    });

    it('updateSlotFieldInTasks: 時刻以外（翌日フラグそのもの）は付け直さない', () => {
        const next = updateSlotFieldInTasks(base, 1, 's1', 'is_overnight', true);
        expect(next[0].time_slots[0].is_overnight).toBe(true);
    });

    it('addSlotToTasks: 空の枠を末尾に足す', () => {
        const next = addSlotToTasks(base, 2, 'new-x');
        expect(next[1].time_slots.map(s => s.slot_id)).toEqual(['s2', 'new-x']);
    });

    it('removeSlotFromTasks: 保存済みの行は削除予定に入れ、枠が無くなれば空の枠を残す', () => {
        const next = removeSlotFromTasks(base, 1, 's1', 11, 'new-y');
        expect(next[0].deleted_record_ids).toEqual([11]);
        expect(next[0].time_slots).toEqual([newEmptySlot('new-y')]);
    });

    it('removeSlotFromTasks: 未保存の枠は削除予定に入れない', () => {
        const two = addSlotToTasks(base, 2, 'new-x');
        const next = removeSlotFromTasks(two, 2, 'new-x', null, 'unused');
        expect(next[1].deleted_record_ids).toEqual([]);
        expect(next[1].time_slots.map(s => s.slot_id)).toEqual(['s2']);
    });
});

describe('moveTask', () => {
    const list = [{ id: 1 }, { id: 2 }, { id: 3 }];
    it('from を to の位置へ動かす（id は文字列でも数値でもよい）', () => {
        expect(moveTask(list, 1, '3')!.map(t => t.id)).toEqual([2, 3, 1]);
        expect(moveTask(list, '3', 1)!.map(t => t.id)).toEqual([3, 1, 2]);
    });
    it('同じ・無い・null なら null', () => {
        expect(moveTask(list, 1, 1)).toBeNull();
        expect(moveTask(list, 1, 9)).toBeNull();
        expect(moveTask(list, null, 1)).toBeNull();
    });
});

describe('前日コピー', () => {
    const src = [
        { id: 91, project_task_id: 1, start_time: '08:00:00', end_time: '12:00:00', note: '前日のメモ', work_allowance: true },
        { id: 92, project_task_id: 1, start_time: '13:00:00', end_time: '17:00:00' },
    ];
    const tasks = [
        task(1, [
            { ...newEmptySlot('existing-11'), record_id: 11, start_time: '09:00', end_time: '10:00' },
            { ...newEmptySlot('existing-12'), record_id: 12, hours_only: true, saved_hours: 2 },
        ], { deleted_record_ids: [10, 11] }),
        task(2, [newEmptySlot('s2')]),
    ];

    it('matchCopiedTaskIds: コピー元に記録がある作業項目だけ', () => {
        expect([...matchCopiedTaskIds(tasks, src)]).toEqual([1]);
    });

    it('applyCopiedRecords: 枠を作り直し、保存済みの枠は削除予定（重複なし）、時間数だけの行は残す', () => {
        const next = applyCopiedRecords(tasks, src, new Set([1]), NOW);
        expect(next[0].time_slots).toEqual([
            { slot_id: `copy-${NOW}-1-0`, record_id: null, start_time: '08:00', end_time: '12:00', is_overnight: false },
            { slot_id: `copy-${NOW}-1-1`, record_id: null, start_time: '13:00', end_time: '17:00', is_overnight: false },
            tasks[0].time_slots[1],
        ]);
        expect(next[0].deleted_record_ids).toEqual([10, 11]);
        expect(next[0].today_note).toBe('前日のメモ');
        expect(next[0].work_allowance).toBe(true);
        expect(next[1]).toBe(tasks[1]);
    });
});

describe('作業項目の追加・削除後', () => {
    it('nextTaskOrder: order の最大 + 1。無ければ 1。order の無い項目は 0 として数える', () => {
        expect(nextTaskOrder([])).toBe(1);
        expect(nextTaskOrder([{ order: 3 }, { order: 7 }])).toBe(8);
        expect(nextTaskOrder([{}, {}])).toBe(1);
    });

    it('buildNewTask: DB が返した行から空の枠1つの作業項目を作る', () => {
        expect(buildNewTask({ id: 5, name: '養生', target_hours: 0, progress_percentage: 0, order: 4 }, 'new-z')).toEqual({
            id: 5, name: '養生', target_hours: 0, progress_percentage: 0, order: 4, saved_progress: 0,
            time_slots: [newEmptySlot('new-z')], deleted_record_ids: [], today_note: '', work_allowance: false,
        });
    });

    it('clearTaskInputs: 作業項目は残し、枠・削除予定・メモ・作業手当を空にする', () => {
        const next = clearTaskInputs([task(1, [{ ...newEmptySlot('a'), record_id: 1 }], { deleted_record_ids: [2], today_note: 'x', work_allowance: true, name: '残す' })], NOW);
        expect(next[0]).toMatchObject({
            id: 1, name: '残す', time_slots: [newEmptySlot(`new-${NOW}-1`)], deleted_record_ids: [], today_note: '', work_allowance: false,
        });
    });
});
