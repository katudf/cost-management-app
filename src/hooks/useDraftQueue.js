import { useCallback, useEffect, useRef, useState } from 'react';
import { upsertIntoQueue } from '../utils/draftQueueUtils';
import { clearDraftQueue, removeDraft, removeWorkerDrafts, upsertDraft } from '../utils/offlineCache';

const AUTOSAVE_DELAY_MS = 1000;

/**
 * 作業員画面: 端末に残す未送信の下書き。端末への保存と画面の一覧をそろえて変える。
 * 端末から読み直すのは setDraftQueue(getDraftQueue())（起動時に useWorkerSession が行う）。
 */
export function useDraftQueue() {
    const [draftQueue, setDraftQueue] = useState([]);

    /** 下書きを足す・置き換える。@returns {boolean} 端末に保存できたか */
    const saveDraft = useCallback((payload) => {
        const { entry, saved } = upsertDraft(payload);
        setDraftQueue(prev => upsertIntoQueue(prev, entry));
        return saved;
    }, []);
    /** その現場・日付・作業員の下書きを消す。@returns {boolean} 端末に保存できたか */
    const deleteDraft = useCallback((projectId, date, workerName, workerId) => {
        const { queue, saved } = removeDraft(projectId, date, workerName, workerId);
        setDraftQueue(queue);
        return saved;
    }, []);
    /** その作業員の下書きをすべて消す */
    const deleteWorkerDrafts = useCallback((worker) => setDraftQueue(removeWorkerDrafts(worker.name, worker.id).queue), []);
    /** この端末の下書きをすべて消す */
    const deleteAllDrafts = useCallback(() => {
        clearDraftQueue();
        setDraftQueue([]);
    }, []);

    return { draftQueue, setDraftQueue, saveDraft, deleteDraft, deleteWorkerDrafts, deleteAllDrafts };
}

/**
 * 未送信の入力を、変えてから1秒後に下書きとして残す。
 * 現場×日付 単位で残すため、他の現場/日付の未送信ドラフトは上書きされない。
 * @param {object} params
 * @param {boolean} params.enabled 残す必要があるか（未送信の変更がある）
 * @param {ReturnType<typeof useDraftQueue>['saveDraft']} params.saveDraft
 * @param {{ id: number, name: string } | null} params.worker
 * @returns {() => void} 予約済みの自動保存をやめる。入力を捨てた・記録を消した直後に、古い入力で下書きが戻るのを防ぐ
 */
export function useDraftAutosave({
    enabled, saveDraft, worker, selectedProjectId, selectedDate,
    tasks, subcontractors, deletedSubcontractorIds, breakSettings, overtimeReason, departureInput,
}) {
    // 世代。上げると、それまでに予約された自動保存は書き込まずに終わる
    const epochRef = useRef(0);

    useEffect(() => {
        if (enabled && selectedProjectId && tasks.length > 0) {
            const epoch = epochRef.current;
            const timer = setTimeout(() => {
                if (epochRef.current !== epoch) return;
                // 自動保存の失敗（容量超過など）はここでは通知しない。
                // 1秒ごとに走るのでトーストが鳴り続けてしまう。
                // 送信時の失敗は送信の処理が必ず通知する。
                saveDraft({
                    workerName: worker?.name,
                    workerId: worker?.id,
                    selectedProjectId,
                    selectedDate,
                    tasks,
                    subcontractors,
                    deletedSubcontractorIds,
                    breakDurations: breakSettings?.durations,
                    overtimeReason,
                    departureTime: departureInput,
                    isAutoSaved: true,
                });
            }, AUTOSAVE_DELAY_MS);
            return () => clearTimeout(timer);
        }
        return undefined;
    }, [tasks, subcontractors, deletedSubcontractorIds, breakSettings, overtimeReason, departureInput, enabled, selectedProjectId, selectedDate, worker, saveDraft]);

    return useCallback(() => { epochRef.current += 1; }, []);
}
