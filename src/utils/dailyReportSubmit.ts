/**
 * 作業員画面（WorkerApp）の日報送信の組み立て。
 *
 * もともと WorkerApp.jsx の handleSubmit の中に書かれていたものを、
 * React に依存しない純粋関数として切り出した（docs/specs/worker-daily-report-refactor.md §5.1・§5.5、フェーズ1）。
 * 動きは切り出す前と同じにしてある。DB への送信（saveDailyReport）と画面の更新は WorkerApp に残っている。
 */
import { calculateWorkHours, formatTimeDisplay, inferOvernight, splitRecordOvertime, toMinutes } from './workTimeUtils';
import type { SlotCalc } from './dailyReportCalc';

type Id = string | number;

/** 送信で使う時間枠の列 */
interface SubmitSlot {
    slot_id: string;
    record_id?: Id | null;
    start_time?: string;
    end_time?: string;
    hours_only?: boolean;
    [key: string]: unknown;
}

/** 送信で使う作業項目の列 */
interface SubmitTask {
    id: Id;
    name: string;
    time_slots: SubmitSlot[];
    deleted_record_ids: Id[];
    today_note?: string;
    work_allowance?: boolean;
    [key: string]: unknown;
}

interface SubcontractorInput {
    id: Id;
    company_name?: string | null;
    worker_count?: number | string | null;
    [key: string]: unknown;
}

/** 時間枠を一意に表すキー（作業項目 id と slot_id） */
export const slotKey = (taskId: Id, slotId: string): string => `${taskId}:${slotId}`;

/**
 * 送信前の入力チェック。見つけた順にエラー文を返す（空なら送ってよい）。
 * WorkerApp は1件ずつトーストで知らせる。
 */
export const validateDailyReport = ({
    tasks, tasksWithCalculation, subcontractors, showDepartureField, departureInput, thisFirstStart,
}: {
    tasks: SubmitTask[];
    tasksWithCalculation: Array<{ id: Id; slotCalcs: Array<Pick<SlotCalc, 'netWorkHours'>> }>;
    subcontractors: SubcontractorInput[];
    showDepartureField: boolean;
    departureInput: string;
    thisFirstStart: string | null;
}): string[] => {
    const errors: string[] = [];
    // 片方未入力チェック & 異常時間チェック
    for (const t of tasks) {
        for (let j = 0; j < t.time_slots.length; j++) {
            const slot = t.time_slots[j];
            const tc = tasksWithCalculation.find(calcItem => calcItem.id === t.id);
            const sc = tc ? tc.slotCalcs[j] : { netWorkHours: 0 };

            if ((slot.start_time && !slot.end_time) || (!slot.start_time && slot.end_time)) {
                errors.push(`「${t.name}」の作業時間が片方しか入力されていません。`);
            }
            if (slot.start_time && slot.end_time && slot.start_time === slot.end_time) {
                errors.push(`「${t.name}」の開始時刻と終了時刻が同じです。`);
            }
            if (!(slot.hours_only && !slot.start_time) && sc.netWorkHours > 16) {
                errors.push(`「${t.name}」の実働時間が16時間を超えています。入力内容を確認してください。`);
            }
        }
    }

    if (subcontractors.some(s => s.company_name && (Number(s.worker_count) <= 0 || !Number.isInteger(Number(s.worker_count))))) {
        errors.push('協力業者の人数は1以上の整数を入力してください。');
    }

    if (showDepartureField && departureInput) {
        if (!thisFirstStart) {
            errors.push('会社出発時間を入れるときは、この現場の作業時間も入力してください。');
        } else if ((toMinutes(departureInput) as number) >= (toMinutes(thisFirstStart) as number)) {
            errors.push(`会社出発時間は、この現場の作業開始（${thisFirstStart}）より前にしてください。`);
        }
    }
    return errors;
};

/** save_daily_report に送る更新1件 */
export interface UpdateOp {
    id: Id;
    data: Record<string, unknown>;
    /** 元の行が消えていたら、この内容で追加し直す（この現場の行だけ） */
    fallback_insert?: Record<string, unknown>;
}

export interface RecordOps {
    deleteIds: Id[];
    updateOps: UpdateOp[];
    insertPayloads: Array<Record<string, unknown>>;
    /** insertPayloads と並列: 返った id を書き戻す時間枠のキー */
    insertSlotKeys: string[];
    /** 更新する record_id → 時間枠のキー（追加し直したときの id の書き戻し用） */
    updateSlotKeys: Map<Id, string>;
    /** 空にされ、既存の行を消す時間枠のキー */
    clearedSlotKeys: Set<string>;
    /** 他の現場ごとの、承認が要る時間外の合計（休憩を今の設定で計算し直した値） */
    otherProjectOvertimeTotals: Map<string, number>;
}

/**
 * この現場の入力欄と、同じ日の他の現場の記録から、削除・更新・追加の一覧を作る。
 * - 空にした既存の枠は削除に回す。時間数だけの行（hours_only）は空でも残す
 * - メモは1枠目だけに付ける
 * - 他の現場の時刻付きの記録は今の休憩で計算し直して更新に回す（この現場の更新・削除予定の id は除く）
 *
 * tasks[i] と tasksWithCalculation[i]、time_slots[j] と slotCalcs[j] の添字がそろっている前提
 * （同じ tasks から calculateTasksWithHours で作ったものを渡すこと）。
 */
export const buildRecordOps = ({
    tasks, tasksWithCalculation, dailyRecords, selectedProjectId, projects, targetDate, breakDurations, earlyRuleActive,
}: {
    tasks: SubmitTask[];
    tasksWithCalculation: Array<{ slotCalcs: SlotCalc[] }>;
    dailyRecords: Array<{ id: Id; project_id: Id; start_time?: string | null; end_time?: string | null; overtime_hours?: number | string | null; early_overtime_hours?: number | string | null; early_unapproved_hours?: number | string | null }>;
    selectedProjectId: Id;
    projects: Array<{ id: Id; work_start_allowed_time?: string | null }>;
    targetDate: string;
    breakDurations: number[] | undefined;
    earlyRuleActive: boolean;
}): RecordOps => {
    const deleteIds: Id[] = [];
    const updateOps: UpdateOp[] = [];
    const insertPayloads: Array<Record<string, unknown>> = [];
    const insertSlotKeys: string[] = [];
    const updateSlotKeys = new Map<Id, string>();
    const clearedSlotKeys = new Set<string>();

    for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        const tc = tasksWithCalculation[i];

        // 削除対象（明示的に削除されたレコード）
        for (const delId of t.deleted_record_ids) deleteIds.push(delId);

        for (let j = 0; j < t.time_slots.length; j++) {
            const slot = t.time_slots[j];
            const sc = tc.slotCalcs[j];

            if (!slot.start_time || !slot.end_time) {
                // 空スロットで既存レコードがある場合は削除。
                // ただし管理者が時間数だけで入力した行は、もともと時刻が無いので空でも消さない（明示的な削除は deleted_record_ids で届く）
                if (slot.record_id && !slot.hours_only) {
                    deleteIds.push(slot.record_id);
                    clearedSlotKeys.add(slotKey(t.id, slot.slot_id));
                }
                continue;
            }

            const recordData = {
                hours: sc.netWorkHours || 0,
                // 早出（early_overtime_hours）は DB のトリガーが開始・終了時刻から求める
                overtime_hours: sc.overtimeHours || 0,
                start_time: slot.start_time,
                end_time: slot.end_time,
                note: j === 0 ? (t.today_note || '') : '',
                work_allowance: t.work_allowance || false,
            };

            if (slot.record_id) {
                // 管理者の削除などで元の行が消えていたら、送信内容で追加し直す（作業員の送信を正とする）
                updateOps.push({
                    id: slot.record_id,
                    data: recordData,
                    fallback_insert: { ...recordData, project_task_id: t.id },
                });
                updateSlotKeys.set(slot.record_id, slotKey(t.id, slot.slot_id));
            } else {
                insertPayloads.push({ ...recordData, project_task_id: t.id });
                insertSlotKeys.push(slotKey(t.id, slot.slot_id));
            }
        }
    }

    // 休憩設定は日単位のため、同じ日に別現場へ保存済みの時刻付き実績も再計算する。
    const currentProjectIds = new Set(updateOps.map(op => op.id));
    const deletedRecordIds = new Set(deleteIds);
    const otherProjectOvertimeTotals = new Map<string, number>();
    dailyRecords.forEach(record => {
        if (String(record.project_id) === String(selectedProjectId)) return;
        const projectKey = String(record.project_id);
        if (!otherProjectOvertimeTotals.has(projectKey)) otherProjectOvertimeTotals.set(projectKey, 0);
        if (!record.start_time || !record.end_time) {
            otherProjectOvertimeTotals.set(projectKey, (otherProjectOvertimeTotals.get(projectKey) as number) + splitRecordOvertime(record).late);
            return;
        }
        const startTime = formatTimeDisplay(record.start_time);
        const endTime = formatTimeDisplay(record.end_time);
        const isOvernight = inferOvernight(startTime, endTime);
        const otherProject = projects.find(p => String(p.id) === projectKey);
        const calculated = calculateWorkHours(startTime, endTime, targetDate, isOvernight, breakDurations, {
            active: earlyRuleActive,
            allowedStart: otherProject?.work_start_allowed_time ? formatTimeDisplay(otherProject.work_start_allowed_time) : null,
        });
        otherProjectOvertimeTotals.set(projectKey, (otherProjectOvertimeTotals.get(projectKey) as number) + calculated.lateOvertimeHours);
        if (!currentProjectIds.has(record.id) && !deletedRecordIds.has(record.id)) {
            updateOps.push({
                id: record.id,
                data: { hours: calculated.netWorkHours, overtime_hours: calculated.overtimeHours },
            });
        }
    });

    return { deleteIds, updateOps, insertPayloads, insertSlotKeys, updateSlotKeys, clearedSlotKeys, otherProjectOvertimeTotals };
};

/**
 * 協力業者の送信内容（職長のときだけ呼ぶ）。会社名の無い行は送らない。
 * 仮 id（`temp-<UUID>`）の行は追加に回し、UUID を client_id にする（再送しても二重登録にならない）。
 */
export const buildSubcontractorOps = (subcontractors: SubcontractorInput[]): {
    subcontractorUpdates: Array<{ id: Id; company_name: unknown; worker_count: unknown }>;
    subInsertPayloads: Array<{ client_id: string; company_name: unknown; worker_count: unknown }>;
} => {
    const subcontractorUpdates: Array<{ id: Id; company_name: unknown; worker_count: unknown }> = [];
    const subInsertPayloads: Array<{ client_id: string; company_name: unknown; worker_count: unknown }> = [];
    for (const s of subcontractors) {
        if (!s.company_name) continue;
        if (String(s.id).startsWith('temp-')) {
            subInsertPayloads.push({
                client_id: String(s.id).slice('temp-'.length),
                company_name: s.company_name,
                worker_count: s.worker_count,
            });
        } else {
            subcontractorUpdates.push({ id: s.id, company_name: s.company_name, worker_count: s.worker_count });
        }
    }
    return { subcontractorUpdates, subInsertPayloads };
};

/**
 * 保存結果から「時間枠のキー → 新しい record_id」を作る。
 * inserted_ids は inserts と同じ順で返る。元の行が消えていて追加し直した分（remapped）も新しい id に差し替える。
 */
export const buildInsertedIdMap = (
    insertedIds: Id[],
    insertSlotKeys: string[],
    remapped: Array<{ old_id: Id; new_id: Id }>,
    updateSlotKeys: Map<Id, string>
): Map<string, Id> => {
    const insertedIdByKey = new Map<string, Id>();
    insertedIds.forEach((id, k) => {
        if (insertSlotKeys[k]) insertedIdByKey.set(insertSlotKeys[k], id);
    });
    remapped.forEach(({ old_id, new_id }) => {
        const key = updateSlotKeys.get(old_id);
        if (key) insertedIdByKey.set(key, new_id);
    });
    return insertedIdByKey;
};

/**
 * 送信が通った後の入力欄。送った作業項目だけを書き換える。
 * - 削除予定の id を空にする
 * - 送った進捗を saved_progress にする
 * - 追加した枠に新しい record_id を入れ、空にして消した枠は record_id を外す
 * - キャッシュから読んだ印（from_cache）を外す
 */
export const applySaveResultToTasks = <T extends SubmitTask>(
    tasks: T[],
    { savedTaskIds, insertedIdByKey, clearedSlotKeys, sentProgress }: {
        savedTaskIds: Set<Id>;
        insertedIdByKey: Map<string, Id>;
        clearedSlotKeys: Set<string>;
        sentProgress: Map<Id, unknown>;
    }
): T[] => tasks.map(t => {
    if (!savedTaskIds.has(t.id)) return t;
    return {
        ...t,
        deleted_record_ids: [],
        ...(sentProgress.has(t.id) ? { saved_progress: sentProgress.get(t.id) } : {}),
        time_slots: t.time_slots.map(s => {
            const key = slotKey(t.id, s.slot_id);
            const { from_cache: _fromCache, ...rest } = s;
            if (insertedIdByKey.has(key)) return { ...rest, record_id: insertedIdByKey.get(key) };
            if (clearedSlotKeys.has(key)) return { ...rest, record_id: null };
            return rest;
        }),
    };
});

/**
 * 送信で、キャッシュから読んだ行がサーバーではもう無くなっていないか。
 * そのまま送ると「消えていたら追加し直す」処理で消した日報が復活し、二重に計上されるので送信を止める。
 */
export const hasVanishedCachedRecord = (
    tasks: Array<{ time_slots: Array<{ from_cache?: boolean; record_id?: Id | null }> }>,
    serverRecords: Array<{ id: Id }>
): boolean => {
    const serverRecordIds = new Set(serverRecords.map(r => String(r.id)));
    return tasks.some(t => t.time_slots.some(slot =>
        slot.from_cache && slot.record_id && !serverRecordIds.has(String(slot.record_id))
    ));
};
