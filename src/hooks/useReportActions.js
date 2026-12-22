import { useState } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import { useToast } from '../components/Toast';
import { refreshDailyRecordCaches } from '../utils/dailyReportCache';
import { describeSaveError } from '../utils/dailyReportSave';
import { buildNewTask, matchCopiedTaskIds, nextTaskOrder } from '../utils/dailyReportTasks';
import { isSameDraftTarget } from '../utils/draftQueueUtils';
import { submitTargetKey } from '../utils/workerSubmitStatus';
import {
    deleteProjectDayRecords, fetchLatestRecordDateBefore, fetchTaskRecords, fetchWorkerDailyRecords, insertProjectTask,
} from './useDailyReport';

/**
 * 作業員画面: 送信のほかに DB とやり取りする操作（前回の作業のコピー・作業項目の追加・入力済み現場の削除）。
 * どれも送信中（blockWhileSaving が true）は何もしない。
 */
export function useReportActions({
    worker, selectedProjectId, selectedDate, projects, tasks, hasUnsavedChanges, draftQueue, dispatchForm,
    blockWhileSaving, cancelScheduledAutosave, deleteDraft, reloadDeparture, setIsLoading, setSentStamp, setWorkerDailyAllRecords,
    loadPendingApprovals, loadPendingAllowanceApprovals,
}) {
    const { showToast } = useToast();
    const { confirm, prompt } = useConfirm();
    const [isCopyingPreviousDay, setIsCopyingPreviousDay] = useState(false);

    // 直前に入力実績がある日のこの現場のデータを、現在の日付にコピーする
    const handleCopyPreviousDay = async () => {
        if (blockWhileSaving()) return;
        if (!selectedProjectId || !worker) {
            showToast('先に現場を選択してください。', 'error');
            return;
        }
        setIsCopyingPreviousDay(true);
        try {
            // 現在の日付より前で、この作業員・この現場に実績がある最新の日付を1件取得
            const sourceDate = await fetchLatestRecordDateBefore(selectedProjectId, worker.name, selectedDate);
            if (!sourceDate) {
                showToast('この現場で、これより前の入力データが見つかりませんでした。', 'warning');
                return;
            }

            // その日のこの作業員・この現場の全レコードを取得
            const srcRecords = await fetchTaskRecords(selectedProjectId, worker.name, sourceDate);
            if (srcRecords.length === 0) {
                showToast('コピー元のデータが見つかりませんでした。', 'warning');
                return;
            }

            const ok = await confirm({
                title: '前回の作業をコピー',
                message: `${sourceDate} の入力内容を現在の入力欄にコピーします。${hasUnsavedChanges ? '未送信の入力内容は上書きされます。' : ''}コピー元にある作業項目は、この日の送信済みの時間も送信時に置き換わります。よろしいですか？`,
                confirmText: 'コピーする',
                variant: hasUnsavedChanges ? 'danger' : 'primary',
            });
            if (!ok) return;

            // 現在表示中の作業項目のうち、コピー元に実績があるものだけを対象にする
            const matchedTaskIds = matchCopiedTaskIds(tasks, srcRecords);
            if (matchedTaskIds.size === 0) {
                showToast(`${sourceDate} の実績はありましたが、現在の作業項目と一致するものがありませんでした。`, 'warning');
                return;
            }

            dispatchForm({ type: 'PREVIOUS_DAY_COPIED', records: srcRecords, matchedTaskIds, now: Date.now() });
            showToast(`${sourceDate} の作業を${matchedTaskIds.size}件コピーしました。内容を確認して送信してください。`, 'success');
        } catch (e) {
            console.error('Copy previous day error:', e);
            showToast('前回の作業のコピーに失敗しました。', 'error');
        } finally {
            setIsCopyingPreviousDay(false);
        }
    };

    // 作業項目の追加（職長か、職長のいない現場）
    const handleAddNewTask = async () => {
        if (blockWhileSaving()) return;
        if (!selectedProjectId) return;
        
        const project = projects.find(p => p.id === Number(selectedProjectId));
        const isForeman = project && project.foreman_worker_id === worker.id;
        const hasNoForeman = project && !project.foreman_worker_id;
        if (!isForeman && !hasNoForeman) {
            showToast("新しい作業項目の追加は職長のみ可能です。追加が必要な場合は職長に依頼してください。", 'error');
            return;
        }

        const taskName = await prompt({
            title: '作業項目の追加',
            message: '追加する作業項目の名称を入力してください。',
            placeholder: '例：屋根：高圧洗浄',
            confirmText: '追加する',
        });
        if (!taskName || taskName.trim() === '') return;
        setIsLoading(true);
        try {
            const newTaskOrder = nextTaskOrder(tasks);
            const ins = await insertProjectTask({
                projectId: selectedProjectId,
                name: taskName.trim(),
                order: newTaskOrder,
                workerId: worker.id,
                workerName: worker.name,
            });
            dispatchForm({ type: 'TASK_ADDED', task: buildNewTask(ins, `new-${Date.now()}`) });
        } catch (e) { console.error(e); showToast(describeSaveError(e, { action: '作業項目を追加', fallback: '作業項目の追加に失敗しました。' }), 'error'); }
        finally { setIsLoading(false); }
    };

    // 入力済み現場レコードの削除
    const handleDeleteProjectRecords = async (project) => {
        if (blockWhileSaving()) return;
        const dateLabel = new Date(selectedDate + 'T00:00:00').toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' });
        const isSelectedProject = String(selectedProjectId) === String(project.id);
        // 削除済みの記録を指す下書きを残すと、復元・送信で記録がよみがえる。下書きも一緒に消すので、その旨を伝える
        const hasDraft = draftQueue.some(d => isSameDraftTarget(d, project.id, selectedDate, worker.name, worker.id));
        const draftNote = hasDraft || (isSelectedProject && hasUnsavedChanges)
            ? '\n未送信の入力内容・下書きも破棄されます。'
            : '';
        const ok = await confirm({
            title: '入力記録の削除',
            message: `「${project.name}」の ${dateLabel} の入力記録をすべて削除しますか？${draftNote}\nこの操作は取り消せません。`,
            confirmText: '削除する',
            variant: 'danger',
        });
        if (!ok) return;

        let deleted = false;
        try {
            await deleteProjectDayRecords({
                projectId: project.id,
                workerName: worker.name,
                date: selectedDate,
            });
            deleted = true;

            // 削除した現場が現在選択中なら入力欄をリセットする。
            // 予約済みの自動保存は削除前の入力（削除済みの record_id）を持つので、世代を上げて書き込ませない
            if (isSelectedProject) {
                cancelScheduledAutosave();
                dispatchForm({ type: 'PROJECT_DAY_CLEARED', now: Date.now() });
            }

            // 消したので「送信済み」の表示も外す
            const deletedKey = submitTargetKey(worker.id, project.id, selectedDate);
            setSentStamp(current => (current?.key === deletedKey ? null : current));

            // この現場・日付の下書きは削除済みの record_id を持つため、残すと復元・送信で記録がよみがえる
            deleteDraft(project.id, selectedDate, worker.name, worker.id);
            // 承認申請も一緒に消えるので、職長の承認待ち一覧を取り直す
            loadPendingApprovals();
            loadPendingAllowanceApprovals();

            // 消した記録がオフライン用のキャッシュに残らないようにする（空になった現場も空で書き直す）。
            // 取り直せなかったときに古い内容を残さないよう、先に消しておく
            refreshDailyRecordCaches(worker.id, selectedDate, [String(project.id)], null);

            // その現場への会社出発時間も DB で一緒に消えたので、読み直す（古い版のまま送ると競合で止まる）
            await reloadDeparture();

            // workerDailyAllRecords を再取得
            const latestDailyRecords = await fetchWorkerDailyRecords(worker.name, selectedDate);
            setWorkerDailyAllRecords(latestDailyRecords);
            refreshDailyRecordCaches(worker.id, selectedDate, [String(project.id)], latestDailyRecords);

            showToast(`「${project.name}」の入力記録を削除しました。`, 'success');
        } catch (e) {
            console.error(e);
            if (deleted) {
                // 削除自体は成功している。表示の更新だけが失敗した状態。
                showToast('削除しましたが、画面の更新に失敗しました。再読み込みしてください。', 'warning');
            } else {
                showToast('削除に失敗しました。', 'error');
            }
        }
    };

    return { isCopyingPreviousDay, handleCopyPreviousDay, handleAddNewTask, handleDeleteProjectRecords };
}
