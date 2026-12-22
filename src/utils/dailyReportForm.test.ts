import { describe, expect, it } from 'vitest';
import {
    dailyReportFormReducer as reduce, initialDailyReportForm, type DailyReportFormAction, type DailyReportFormState,
} from './dailyReportForm';
import { mapRecordsToTasks, type WorkerTask } from './dailyReportTasks';

const tasks = (): WorkerTask[] => mapRecordsToTasks(
    [{ id: 1, name: '下地処理' }, { id: 2, name: '上塗り' }],
    [{ id: 100, project_task_id: 1, start_time: '08:00:00', end_time: '12:00:00', hours: 3.75, note: 'メモ' }],
    { fromCache: false, now: 1 }
);
const state = (over: Partial<DailyReportFormState> = {}): DailyReportFormState => ({
    tasks: tasks(), subcontractors: [{ id: 9, company_name: 'A社', worker_count: 2 }], deletedSubcontractorIds: [], overtimeReason: '理由', hasUnsavedChanges: false, ...over,
});
const slotId = 'existing-100';

describe('どの操作で「未送信」にするか', () => {
    const marks: DailyReportFormAction[] = [
        { type: 'TASK_FIELD_CHANGED', taskId: 1, field: 'today_note', value: 'x' },
        { type: 'TASK_ADDED', task: tasks()[0] },
        { type: 'SLOT_FIELD_CHANGED', taskId: 1, slotId, field: 'end_time', value: '11:00' },
        { type: 'SLOT_ADDED', taskId: 1, slotId: 'new-1' },
        { type: 'SLOT_REMOVED', taskId: 1, slotId, recordId: 100, emptySlotId: 'new-1' },
        { type: 'PREVIOUS_DAY_COPIED', records: [], matchedTaskIds: new Set(), now: 1 },
        { type: 'OVERTIME_REASON_CHANGED', reason: 'x' },
        { type: 'SUBCONTRACTOR_ADDED', id: 'temp-1' },
        { type: 'SUBCONTRACTOR_CHANGED', id: 9, field: 'worker_count', value: 3 },
        { type: 'SUBCONTRACTOR_REMOVED', id: 9 },
        { type: 'RESTORED_FROM_DRAFT', tasks: [], subcontractors: [], deletedSubcontractorIds: [] },
        { type: 'UNSAVED_SET', value: true },
    ];
    it.each(marks.map(a => [a.type, a] as const))('%s は付ける', (_type, action) => {
        expect(reduce(state(), action).hasUnsavedChanges).toBe(true);
    });

    const clears: DailyReportFormAction[] = [
        { type: 'LOADED', tasks: [], subcontractors: [] },
        { type: 'RESET' },
        { type: 'PROJECT_DAY_CLEARED', now: 1 },
        { type: 'UNSAVED_SET', value: false },
    ];
    it.each(clears.map(a => [a.type, a] as const))('%s は外す', (_type, action) => {
        expect(reduce(state({ hasUnsavedChanges: true }), action).hasUnsavedChanges).toBe(false);
    });

    const keeps: DailyReportFormAction[] = [
        { type: 'TASKS_CLEARED' },
        { type: 'LOAD_STARTED' },
        { type: 'OVERTIME_REASON_LOADED', reason: 'x' },
        { type: 'TASKS_REORDERED', fromId: 1, toId: 2 },
        { type: 'SUBMIT_SUCCEEDED', result: { savedTaskIds: new Set([1]), insertedIdByKey: new Map(), clearedSlotKeys: new Set(), sentProgress: new Map() } },
        { type: 'SUBCONTRACTORS_REFRESHED', subcontractors: [] },
    ];
    it.each(keeps.map(a => [a.type, a] as const))('%s は変えない', (_type, action) => {
        expect(reduce(state({ hasUnsavedChanges: true }), action).hasUnsavedChanges).toBe(true);
        expect(reduce(state({ hasUnsavedChanges: false }), action).hasUnsavedChanges).toBe(false);
    });
});

describe('読み込みと切替', () => {
    it('読み込んだら、削除予定の協力業者を空にする。理由は別に読むので残す', () => {
        const next = reduce(state({ deletedSubcontractorIds: [5] }), { type: 'LOADED', tasks: [], subcontractors: [{ id: 7 }] });
        expect(next).toEqual({ tasks: [], subcontractors: [{ id: 7 }], deletedSubcontractorIds: [], overtimeReason: '理由', hasUnsavedChanges: false });
    });
    it('読み込みの開始では、作業項目と協力業者だけを空にする', () => {
        expect(reduce(state({ deletedSubcontractorIds: [5] }), { type: 'LOAD_STARTED' })).toMatchObject({ tasks: [], subcontractors: [], deletedSubcontractorIds: [5], overtimeReason: '理由' });
    });
    it('理由を持たない古い下書きなら、入力欄の理由を残す。空の理由は空にする', () => {
        const draft = { type: 'RESTORED_FROM_DRAFT', tasks: [], subcontractors: [], deletedSubcontractorIds: [3] } as const;
        expect(reduce(state(), { ...draft, tasks: [], subcontractors: [], deletedSubcontractorIds: [3] })).toMatchObject({ overtimeReason: '理由', deletedSubcontractorIds: [3] });
        expect(reduce(state(), { ...draft, tasks: [], subcontractors: [], deletedSubcontractorIds: [], reason: '' }).overtimeReason).toBe('');
    });
});

describe('協力業者', () => {
    it('保存済みの行を消したら削除予定に入れ、まだ保存していない行は入れない', () => {
        const added = reduce(state(), { type: 'SUBCONTRACTOR_ADDED', id: 'temp-1' });
        expect(added.subcontractors[1]).toEqual({ id: 'temp-1', company_name: '', worker_count: 1 });
        expect(reduce(added, { type: 'SUBCONTRACTOR_REMOVED', id: 'temp-1' })).toMatchObject({ deletedSubcontractorIds: [], subcontractors: [{ id: 9 }] });
        expect(reduce(added, { type: 'SUBCONTRACTOR_REMOVED', id: 9 })).toMatchObject({ deletedSubcontractorIds: [9], subcontractors: [{ id: 'temp-1' }] });
    });
    it('取り直したら、削除予定も空にする', () => {
        expect(reduce(state({ deletedSubcontractorIds: [9] }), { type: 'SUBCONTRACTORS_REFRESHED', subcontractors: [] })).toMatchObject({ subcontractors: [], deletedSubcontractorIds: [] });
    });
});

describe('作業項目', () => {
    it('記録を消したら、作業項目は残して時間・メモ・理由を空にする', () => {
        const next = reduce(state(), { type: 'PROJECT_DAY_CLEARED', now: 2 });
        expect(next.tasks.map(t => t.name)).toEqual(['下地処理', '上塗り']);
        expect(next.tasks[0]).toMatchObject({ today_note: '', deleted_record_ids: [], time_slots: [{ record_id: null, start_time: '' }] });
        expect(next.overtimeReason).toBe('');
        expect(next.subcontractors).toHaveLength(1);
    });
    it('並び替えられないときは、同じ state を返す', () => {
        const s = state();
        expect(reduce(s, { type: 'TASKS_REORDERED', fromId: 1, toId: 99 })).toBe(s);
        expect(reduce(s, { type: 'TASKS_REORDERED', fromId: 1, toId: 2 }).tasks.map(t => t.id)).toEqual([2, 1]);
    });
    it('時間枠の無い作業に枠を足してから時刻を入れる（続けて送った action が前の結果に積み重なる）', () => {
        const actions: DailyReportFormAction[] = [
            { type: 'SLOT_ADDED', taskId: 2, slotId: 'new-9' },
            { type: 'SLOT_FIELD_CHANGED', taskId: 2, slotId: 'new-9', field: 'start_time', value: '22:00' },
            { type: 'SLOT_FIELD_CHANGED', taskId: 2, slotId: 'new-9', field: 'end_time', value: '02:00' },
        ];
        const next = actions.reduce(reduce, state());
        expect(next.tasks[1].time_slots.at(-1)).toMatchObject({ slot_id: 'new-9', start_time: '22:00', end_time: '02:00', is_overnight: true });
        expect(next.tasks[0]).toEqual(tasks()[0]);
    });
});

it('元の state は書き換えない', () => {
    const s = state();
    const before = structuredClone(s);
    reduce(s, { type: 'SLOT_REMOVED', taskId: 1, slotId, recordId: 100, emptySlotId: 'new-1' });
    reduce(s, { type: 'SUBCONTRACTOR_REMOVED', id: 9 });
    expect(s).toEqual(before);
    expect(initialDailyReportForm.tasks).toEqual([]);
});
