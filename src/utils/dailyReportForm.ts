/**
 * 作業員画面（WorkerApp）の入力フォームの状態と、その変え方（docs/specs/worker-daily-report-refactor.md §5.2）。
 *
 * どの操作で「未送信」にするかをここだけで決める（呼び出し側で印を付け忘れないため）。
 * 現在時刻やランダムな ID は action で受け取り、この中では作らない。
 */
import {
    addSlotToTasks, applyCopiedRecords, clearTaskInputs, moveTask, removeSlotFromTasks, updateSlotFieldInTasks,
    type TaskRecordRow, type WorkerTask,
} from './dailyReportTasks';
import { applySaveResultToTasks } from './dailyReportSubmit';

type Id = string | number;

/** 協力業者の1行。まだ保存していない行の id は 'temp-' で始まる */
export interface SubcontractorRow {
    id: Id;
    company_name?: string | null;
    worker_count?: number | null;
    [key: string]: unknown;
}

export interface DailyReportFormState {
    tasks: WorkerTask[];
    subcontractors: SubcontractorRow[];
    /** 画面で消した、保存済みの協力業者。送信したときに DB からも消す */
    deletedSubcontractorIds: Id[];
    overtimeReason: string;
    /** 会社に送っていない変更があるか */
    hasUnsavedChanges: boolean;
}

export const initialDailyReportForm: DailyReportFormState = {
    tasks: [], subcontractors: [], deletedSubcontractorIds: [], overtimeReason: '', hasUnsavedChanges: false,
};

type SaveResult = Parameters<typeof applySaveResultToTasks>[1];

export type DailyReportFormAction =
    // ---- 読み込み・切替 ----
    /** 現場か作業員が決まっていない */
    | { type: 'TASKS_CLEARED' }
    /** 現場の読み込みを始める。前の現場・日付の入力欄を残さない（未送信の印は変えない） */
    | { type: 'LOAD_STARTED' }
    | { type: 'LOADED'; tasks: WorkerTask[]; subcontractors: SubcontractorRow[] }
    | { type: 'OVERTIME_REASON_LOADED'; reason: string }
    /** 作業員の切替 */
    | { type: 'RESET' }
    /** reason が undefined（理由を持たない古い下書き）なら、入力欄の理由をそのまま残す */
    | { type: 'RESTORED_FROM_DRAFT'; tasks: WorkerTask[]; subcontractors: SubcontractorRow[]; deletedSubcontractorIds: Id[]; reason?: string }
    // ---- 入力 ----
    | { type: 'TASK_FIELD_CHANGED'; taskId: Id; field: string; value: unknown }
    | { type: 'TASKS_REORDERED'; fromId: Id; toId: Id }
    | { type: 'TASK_ADDED'; task: WorkerTask }
    | { type: 'SLOT_FIELD_CHANGED'; taskId: Id; slotId: string; field: string; value: unknown }
    | { type: 'SLOT_ADDED'; taskId: Id; slotId: string }
    | { type: 'SLOT_REMOVED'; taskId: Id; slotId: string; recordId: Id | null | undefined; emptySlotId: string }
    | { type: 'PREVIOUS_DAY_COPIED'; records: TaskRecordRow[]; matchedTaskIds: Set<Id>; now: number }
    | { type: 'OVERTIME_REASON_CHANGED'; reason: string }
    | { type: 'SUBCONTRACTOR_ADDED'; id: string }
    | { type: 'SUBCONTRACTOR_CHANGED'; id: Id; field: string; value: unknown }
    | { type: 'SUBCONTRACTOR_REMOVED'; id: Id }
    // ---- 送信・削除 ----
    /** この現場・日付の記録を消した */
    | { type: 'PROJECT_DAY_CLEARED'; now: number }
    | { type: 'SUBMIT_SUCCEEDED'; result: SaveResult }
    | { type: 'SUBCONTRACTORS_REFRESHED'; subcontractors: SubcontractorRow[] }
    /** フォームの外の変更（休憩・出発時間）、破棄しての移動、送信の完了 */
    | { type: 'UNSAVED_SET'; value: boolean };

const isUnsavedRow = (id: Id) => String(id).startsWith('temp-');

export function dailyReportFormReducer(state: DailyReportFormState, action: DailyReportFormAction): DailyReportFormState {
    switch (action.type) {
        case 'TASKS_CLEARED':
            return { ...state, tasks: [] };
        case 'LOAD_STARTED':
            return { ...state, tasks: [], subcontractors: [] };
        case 'LOADED':
            return {
                ...state, tasks: action.tasks, subcontractors: action.subcontractors, deletedSubcontractorIds: [], hasUnsavedChanges: false,
            };
        case 'OVERTIME_REASON_LOADED':
            return { ...state, overtimeReason: action.reason };
        case 'RESET':
            return { ...state, tasks: [], subcontractors: [], deletedSubcontractorIds: [], hasUnsavedChanges: false };
        case 'RESTORED_FROM_DRAFT':
            return {
                tasks: action.tasks,
                subcontractors: action.subcontractors,
                deletedSubcontractorIds: action.deletedSubcontractorIds,
                overtimeReason: action.reason ?? state.overtimeReason,
                hasUnsavedChanges: true,
            };
        case 'TASK_FIELD_CHANGED':
            return {
                ...state, hasUnsavedChanges: true,
                tasks: state.tasks.map(t => (t.id === action.taskId ? { ...t, [action.field]: action.value } : t)),
            };
        case 'TASKS_REORDERED': {
            // 並び順は端末だけの設定なので、未送信にしない
            const tasks = moveTask(state.tasks, action.fromId, action.toId);
            return tasks ? { ...state, tasks } : state;
        }
        case 'TASK_ADDED':
            return { ...state, hasUnsavedChanges: true, tasks: [...state.tasks, action.task] };
        case 'SLOT_FIELD_CHANGED':
            // 時刻を変えたら翌日フラグを読み込み時と同じ規則で付け直す（チェックボックスで上書き可）
            return {
                ...state, hasUnsavedChanges: true,
                tasks: updateSlotFieldInTasks(state.tasks, action.taskId, action.slotId, action.field, action.value),
            };
        case 'SLOT_ADDED':
            return { ...state, hasUnsavedChanges: true, tasks: addSlotToTasks(state.tasks, action.taskId, action.slotId) };
        case 'SLOT_REMOVED':
            // 保存済みの行は送信時に消す。枠が無くなったら空の枠を1つ残す
            return {
                ...state, hasUnsavedChanges: true,
                tasks: removeSlotFromTasks(state.tasks, action.taskId, action.slotId, action.recordId, action.emptySlotId),
            };
        case 'PREVIOUS_DAY_COPIED':
            // この日に保存済みの枠は送信時に削除する（残すと二重計上になる）。時間数だけの行は残す
            return {
                ...state, hasUnsavedChanges: true,
                tasks: applyCopiedRecords(state.tasks, action.records, action.matchedTaskIds, action.now),
            };
        case 'OVERTIME_REASON_CHANGED':
            return { ...state, hasUnsavedChanges: true, overtimeReason: action.reason };
        case 'SUBCONTRACTOR_ADDED':
            return {
                ...state, hasUnsavedChanges: true,
                subcontractors: [...state.subcontractors, { id: action.id, company_name: '', worker_count: 1 }],
            };
        case 'SUBCONTRACTOR_CHANGED':
            return {
                ...state, hasUnsavedChanges: true,
                subcontractors: state.subcontractors.map(s => (s.id === action.id ? { ...s, [action.field]: action.value } : s)),
            };
        case 'SUBCONTRACTOR_REMOVED':
            return {
                ...state, hasUnsavedChanges: true,
                deletedSubcontractorIds: isUnsavedRow(action.id) ? state.deletedSubcontractorIds : [...state.deletedSubcontractorIds, action.id],
                subcontractors: state.subcontractors.filter(s => s.id !== action.id),
            };
        case 'PROJECT_DAY_CLEARED':
            return { ...state, tasks: clearTaskInputs(state.tasks, action.now), overtimeReason: '', hasUnsavedChanges: false };
        case 'SUBMIT_SUCCEEDED':
            // 未送信の印はまだ外さない（承認申請や休憩設定の保存の結果を見てから UNSAVED_SET で決める）
            return { ...state, tasks: applySaveResultToTasks(state.tasks, action.result) };
        case 'SUBCONTRACTORS_REFRESHED':
            return { ...state, subcontractors: action.subcontractors, deletedSubcontractorIds: [] };
        case 'UNSAVED_SET':
            return state.hasUnsavedChanges === action.value ? state : { ...state, hasUnsavedChanges: action.value };
    }
}
