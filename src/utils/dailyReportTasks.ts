/**
 * 作業員画面（WorkerApp）の入力欄（作業項目と時間枠）の組み立てと書き換え。
 *
 * もともと WorkerApp.jsx の中に setState の更新関数として書かれていたものを、
 * React に依存しない純粋関数として切り出した（docs/specs/worker-daily-report-refactor.md §5.1、フェーズ1）。
 * 動きは切り出す前と同じにしてある。現在時刻（slot_id に使う）は引数で受け取る。
 */
import { formatTimeDisplay, inferOvernight, splitRecordOvertime } from './workTimeUtils';

/** 入力欄の時間枠1つ。読み込んだ行は record_id を持つ */
export interface TimeSlot {
    slot_id: string;
    record_id: string | number | null;
    start_time: string;
    end_time: string;
    is_overnight: boolean;
    /** 管理者が時間数だけで入力した行（時刻なし） */
    hours_only?: boolean;
    saved_hours?: number;
    saved_overtime_hours?: number;
    saved_early_overtime_hours?: number;
    /** 端末のキャッシュから読んだ行 */
    from_cache?: boolean;
    [key: string]: unknown;
}

/** 入力欄の作業項目1つ */
export interface WorkerTask {
    id: string | number;
    name: string;
    time_slots: TimeSlot[];
    deleted_record_ids: Array<string | number>;
    today_note?: string;
    work_allowance?: boolean;
    [key: string]: unknown;
}

/** ProjectTasks の行（読み込みで使う列だけ） */
export interface ProjectTaskRow {
    id: string | number;
    name?: string | null;
    target_hours?: number | null;
    progress_percentage?: number | null;
    [key: string]: unknown;
}

/** TaskRecords の行（読み込みで使う列だけ） */
export interface TaskRecordRow {
    id: string | number;
    project_task_id: string | number;
    start_time?: string | null;
    end_time?: string | null;
    hours?: number | string | null;
    overtime_hours?: number | string | null;
    note?: string | null;
    work_allowance?: boolean | null;
    [key: string]: unknown;
}

/** 空の時間枠 */
export const newEmptySlot = (slotId: string): TimeSlot => ({
    slot_id: slotId,
    record_id: null,
    start_time: '',
    end_time: '',
    is_overnight: false,
});

/**
 * 読み込んだ作業項目と自分の記録から、入力欄の作業項目を作る。
 * 記録の無い作業項目には空の時間枠を1つ付ける（slot_id は `new-<now>-<作業項目id>`）。
 *
 * ⚠️ 今は `order` を持たせていない（作業項目を追加すると order が 1 になる不具合 P4-2 の原因）。
 *    直すのはフェーズ4（動きが変わるため）。
 */
export const mapRecordsToTasks = (
    taskRows: ProjectTaskRow[] | null | undefined,
    recordRows: TaskRecordRow[] | null | undefined,
    { fromCache = false, now }: { fromCache?: boolean; now: number }
): WorkerTask[] => (taskRows || []).map(t => {
    // 複数レコード対応: filter で全レコード取得
    const todayRecords = (recordRows || []).filter(r => r.project_task_id === t.id);
    const time_slots: TimeSlot[] = todayRecords.length > 0
        ? todayRecords.map(r => ({
            slot_id: `existing-${r.id}`,
            record_id: r.id,
            start_time: formatTimeDisplay(r.start_time) || '',
            end_time: formatTimeDisplay(r.end_time) || '',
            is_overnight: inferOvernight(formatTimeDisplay(r.start_time), formatTimeDisplay(r.end_time)),
            // 管理者が時間数だけで入力した行（時刻なし）。入力欄は空になるが、空のまま送信しても消さない。
            // 保存済みの時間数をそのまま持ち、この現場の時間・人工・残業に数える（他の現場から見たときと同じ値にする）
            hours_only: !r.start_time,
            ...(!r.start_time ? {
                saved_hours: Number(r.hours) || 0,
                saved_overtime_hours: Number(r.overtime_hours) || 0,
                // splitRecordOvertime は DB の行（数値の列）を受け取る。読み込んだ行をそのまま渡す
                saved_early_overtime_hours: splitRecordOvertime(r as unknown as Parameters<typeof splitRecordOvertime>[0]).early,
            } : {}),
            // 端末のキャッシュから読んだ行（電波が無いとき）。サーバーではもう消されているかもしれない
            ...(fromCache ? { from_cache: true } : {}),
        }))
        : [newEmptySlot(`new-${now}-${t.id}`)];

    return {
        id: t.id,
        name: t.name || '',
        target_hours: t.target_hours || 0,
        progress_percentage: t.progress_percentage || 0,
        // 読み込んだときの進捗。変えた作業項目だけを、この値と一緒に送る（buildProgressPayload）
        saved_progress: t.progress_percentage ?? null,
        time_slots,
        deleted_record_ids: [],
        today_note: todayRecords.length > 0 ? (todayRecords[0].note || '') : '',
        work_allowance: todayRecords.length > 0 ? (todayRecords[0].work_allowance || false) : false,
    };
});

/**
 * 時間枠の1項目を書き換える。
 * 時刻を変えたら翌日フラグを読み込み時と同じ規則で付け直す（チェックボックスで上書き可）。
 */
export const updateSlotFieldInTasks = <T extends WorkerTask>(
    tasks: T[], taskId: T['id'], slotId: string, field: string, value: unknown
): T[] => tasks.map(t => {
    if (t.id !== taskId) return t;
    return {
        ...t, time_slots: t.time_slots.map(s => {
            if (s.slot_id !== slotId) return s;
            const next: TimeSlot = { ...s, [field]: value };
            if (field === 'start_time' || field === 'end_time') {
                next.is_overnight = inferOvernight(next.start_time, next.end_time);
            }
            return next;
        }),
    };
});

/** 作業項目に空の時間枠を足す */
export const addSlotToTasks = <T extends WorkerTask>(tasks: T[], taskId: T['id'], slotId: string): T[] =>
    tasks.map(t => (t.id !== taskId ? t : { ...t, time_slots: [...t.time_slots, newEmptySlot(slotId)] }));

/**
 * 時間枠を消す。保存済みの行（recordId あり）は送信時に消すよう deleted_record_ids に入れる。
 * 枠が無くなったら空の枠を1つ残す（slot_id は emptySlotId）。
 */
export const removeSlotFromTasks = <T extends WorkerTask>(
    tasks: T[], taskId: T['id'], slotId: string, recordId: string | number | null | undefined, emptySlotId: string
): T[] => tasks.map(t => {
    if (t.id !== taskId) return t;
    const newSlots = t.time_slots.filter(s => s.slot_id !== slotId);
    const newDeleted = recordId ? [...t.deleted_record_ids, recordId] : t.deleted_record_ids;
    return {
        ...t,
        time_slots: newSlots.length > 0 ? newSlots : [newEmptySlot(emptySlotId)],
        deleted_record_ids: newDeleted,
    };
});

/**
 * fromId の作業項目を toId の位置へ動かす（長押しドラッグの並び替え）。
 * どちらかが無い・同じなら null を返す（呼び出し側は何もしない）。id は String でそろえて比べる。
 */
export const moveTask = <T extends { id: string | number }>(
    tasks: T[], fromId: string | number | null | undefined, toId: string | number | null | undefined
): T[] | null => {
    if (fromId == null || toId == null || String(fromId) === String(toId)) return null;
    const fromIndex = tasks.findIndex(t => String(t.id) === String(fromId));
    const toIndex = tasks.findIndex(t => String(t.id) === String(toId));
    if (fromIndex === -1 || toIndex === -1) return null;
    const next = [...tasks];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    return next;
};

/** 前日コピーの対象: 今の作業項目のうち、コピー元に記録があるものの id */
export const matchCopiedTaskIds = (
    tasks: Array<{ id: string | number }>, srcRecords: TaskRecordRow[]
): Set<string | number> => new Set(
    tasks.filter(t => srcRecords.some(r => r.project_task_id === t.id)).map(t => t.id)
);

/**
 * 前日（直前に記録がある日）の記録を、今の入力欄にコピーする。
 * - コピー元の時刻で枠を作り直す（slot_id は `copy-<now>-<作業項目id>-<順番>`、record_id は無し）
 * - この日に保存済みの枠は入力欄から消えるので、送信時に削除する（残すと二重計上になる）
 * - 管理者が時間数だけで入力した行は作業員の入力ではないので、消さずに残す
 * - メモと作業手当はコピー元の1行目から取る
 */
export const applyCopiedRecords = <T extends WorkerTask>(
    tasks: T[], srcRecords: TaskRecordRow[], matchedTaskIds: Set<string | number>, now: number
): T[] => tasks.map(t => {
    if (!matchedTaskIds.has(t.id)) return t;
    const srcForTask = srcRecords.filter(r => r.project_task_id === t.id);
    const time_slots: TimeSlot[] = srcForTask.map((r, i) => {
        const start = formatTimeDisplay(r.start_time) || '';
        const end = formatTimeDisplay(r.end_time) || '';
        return {
            slot_id: `copy-${now}-${t.id}-${i}`,
            record_id: null,
            start_time: start,
            end_time: end,
            is_overnight: inferOvernight(start, end),
        };
    });
    const hoursOnlySlots = t.time_slots.filter(s => s.hours_only && s.record_id);
    const replacedRecordIds = t.time_slots
        .filter(s => s.record_id && !s.hours_only)
        .map(s => s.record_id as string | number);
    return {
        ...t,
        time_slots: [...time_slots, ...hoursOnlySlots],
        deleted_record_ids: [...new Set([...(t.deleted_record_ids || []), ...replacedRecordIds])],
        today_note: srcForTask[0].note || '',
        work_allowance: srcForTask[0].work_allowance || false,
    };
});

/** 作業項目の追加（職長）で DB が返した行から、入力欄の作業項目を作る */
export const buildNewTask = (
    inserted: ProjectTaskRow & { order?: number | null }, emptySlotId: string
): WorkerTask => ({
    id: inserted.id, name: inserted.name as string, target_hours: inserted.target_hours, progress_percentage: inserted.progress_percentage, order: inserted.order,
    saved_progress: inserted.progress_percentage ?? null,
    time_slots: [newEmptySlot(emptySlotId)],
    deleted_record_ids: [], today_note: '', work_allowance: false,
});

/** 作業項目を追加するときの order（今の作業項目の order の最大 + 1。無ければ 1） */
export const nextTaskOrder = (tasks: Array<{ order?: unknown }>): number =>
    (tasks.length > 0 ? Math.max(...tasks.map(t => (t.order as number) || 0)) + 1 : 1);

/**
 * 入力記録を現場ごと削除した後の入力欄。作業項目は残し、時間枠を空の1つにして、
 * 削除予定・メモ・作業手当を空にする（slot_id は `new-<now>-<作業項目id>`）。
 */
export const clearTaskInputs = <T extends WorkerTask>(tasks: T[], now: number): T[] => tasks.map(t => ({
    ...t,
    time_slots: [newEmptySlot(`new-${now}-${t.id}`)],
    deleted_record_ids: [],
    today_note: '',
    work_allowance: false,
}));
