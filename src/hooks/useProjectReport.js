import { useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import { fetchDayOvertimeApproval } from '../lib/overtimeApprovals';
import { COMPANY_TASK_PROJECT_NAME, LEGACY_LEAVE_PROJECT_NAMES } from '../utils/constants';
import { mapRecordsToTasks } from '../utils/dailyReportTasks';
import { fetchWithCache, removeCache } from '../utils/offlineCache';
import { applyTaskOrder } from '../utils/taskOrderUtils';
import { allTaskRecordsCacheKey, taskRecordsCacheKey } from '../utils/workerAppSelectors';
import { latestUpdatedAt, submitTargetKey } from '../utils/workerSubmitStatus';
import {
    fetchAllProjectRecordsResult, fetchProjectTasksResult, fetchSubcontractorRecordsResult, fetchTaskRecordsResult, insertDefaultProjectTask,
} from './useDailyReport';

/**
 * 作業員画面: 選んだ現場・日付の日報（作業項目・自分の記録・協力業者・残業の理由・職長用の集計）を読み込み、入力フォームに入れる。
 * 作業員・現場・日付のどれかが変わったら読み直す。下書きの復元に伴う切替では、復元した内容を残す（restore）。
 * @returns
 * - allProjectRecords: 職長用。この現場の全員の記録
 * - dayOvertimeApproval: 表示中の現場・日付の残業申請の状態（送信で承認済みの残業が承認待ちに戻ったかの判定用）。
 *   切替直後や送信後の取り直しで別の現場・日付の状態と取り違えないよう、projectId / date を一緒に持つ
 */
export function useProjectReport({
    worker, selectedProjectId, selectedDate, projects, restore, dispatchForm, rememberRecordVersions,
    setIsLoading, setSaveMessage, setSentStamp,
}) {
    const { showToast } = useToast();
    const [allProjectRecords, setAllProjectRecords] = useState([]);
    const [dayOvertimeApproval, setDayOvertimeApproval] = useState(null);

    useEffect(() => {
        if (!selectedProjectId || !worker) { dispatchForm({ type: 'TASKS_CLEARED' }); return; }

        // 切替後に古い応答が届いても反映しないためのフラグ
        let active = true;
        const wasRestored = restore.trackLoad();
        // 下書き復元で現場・日付が切り替わった直後の読み込みでは、復元した入力内容を上書きしない
        const loadRestore = restore.consume('load', { projectId: selectedProjectId, date: selectedDate });
        const keepRestoredInputs = loadRestore.applied;
        const keepRestoredReason = loadRestore.hasReason;

        // 前の現場・日付の入力欄を残さない。読み込みに失敗したとき前の入力（record_id 付き）が残ると、
        // 別の日・別の現場の日報として送られ、その行が書き換わってしまう
        if (!keepRestoredInputs) dispatchForm({ type: 'LOAD_STARTED' });
        // 作業項目・自分の記録を読み終えたか（読み込みの失敗を知らせる文言を分けるため）
        let reportLoaded = false;

        const loadProjectDetails = async () => {
            setIsLoading(true);
            setSaveMessage('');
            try {
                const targetDate = selectedDate;
                const tasksCacheKey = `project-tasks-directory-${selectedProjectId}`;
                let { data: tData, fromCache: tFromCache } = await fetchWithCache(tasksCacheKey,
                    () => fetchProjectTasksResult(selectedProjectId)
                );
                // 以前のキャッシュ（キー 'project-tasks-…'）は見積金額を含むので、端末から消す
                removeCache(`project-tasks-${selectedProjectId}`);

                // 有給・社内業務などの特別な共通現場で作業項目が未登録の場合は自動生成する（オンライン時のみ）
                const project = projects.find(p => p.id === Number(selectedProjectId));
                const COMMON_PROJECT_NAMES = [COMPANY_TASK_PROJECT_NAME, ...LEGACY_LEAVE_PROJECT_NAMES];
                if (!tFromCache && project && COMMON_PROJECT_NAMES.includes(project.name) && (!tData || tData.length === 0)) {
                    let defaultTaskName = '社内業務・雑務';
                    if (project.name.includes('有給')) {
                        defaultTaskName = '有給休暇';
                    }
                    const insertedData = await insertDefaultProjectTask({
                        projectId: selectedProjectId,
                        name: defaultTaskName,
                        workerId: worker.id,
                        workerName: worker.name,
                    });
                    if (insertedData) {
                        tData = insertedData;
                    }
                }

                if (!active) return;

                const { data: rData, fromCache: rFromCache } = await fetchWithCache(taskRecordsCacheKey(selectedProjectId, worker.id, targetDate),
                    () => fetchTaskRecordsResult(selectedProjectId, worker.name, targetDate)
                );
                const { data: sData } = await fetchWithCache(`subcontractor-records-${selectedProjectId}-${targetDate}`,
                    () => fetchSubcontractorRecordsResult(selectedProjectId, targetDate)
                );

                // 読み込んだ行の版を覚える（キャッシュから読んだ行は古い版になり、送信で競合として止まる）
                if (active) rememberRecordVersions(rData);

                // 作業項目ごとに自分の記録を時間枠にする（記録の無い作業項目は空の枠1つ）
                const mappedTasks = mapRecordsToTasks(tData, rData, { fromCache: rFromCache, now: Date.now() });

                if (!active) return;
                // 送信状態の「送信済み HH:MM」。この現場・日付に記録があれば、いちばん新しい更新時刻を出す
                // （時刻が分からなければ「送信済み」だけ出す）
                setSentStamp((rData || []).length > 0
                    ? { key: submitTargetKey(worker.id, selectedProjectId, targetDate), at: latestUpdatedAt(rData) ?? '' }
                    : null);
                // 読み込み中に下書きが復元された場合も、復元内容を優先する
                if (!keepRestoredInputs && !wasRestored()) {
                    dispatchForm({ type: 'LOADED', tasks: applyTaskOrder(mappedTasks, selectedProjectId), subcontractors: sData || [] });
                }
                reportLoaded = true;

                // 既存の残業申請（理由と承認状態）を読み込む（その現場・その日・この作業員）
                // 下書きを復元した直後は、下書きの理由を優先する
                try {
                    const approval = await fetchDayOvertimeApproval(selectedProjectId, worker.name, selectedDate);
                    if (active) setDayOvertimeApproval({ ...approval, projectId: String(selectedProjectId), date: selectedDate });
                    if (!keepRestoredReason && active && !wasRestored()) dispatchForm({ type: 'OVERTIME_REASON_LOADED', reason: approval.reason });
                } catch (e) {
                    if (active) setDayOvertimeApproval(null);
                    if (!keepRestoredReason && active && !wasRestored()) dispatchForm({ type: 'OVERTIME_REASON_LOADED', reason: '' });
                }
                if (!active) return;

                if (project && project.foreman_worker_id === worker.id) {
                    const { data: allRecords } = await fetchWithCache(allTaskRecordsCacheKey(selectedProjectId),
                        () => fetchAllProjectRecordsResult(selectedProjectId)
                    );
                    if (!active) return;
                    setAllProjectRecords(allRecords || []);
                } else {
                    setAllProjectRecords([]);
                }
            } catch (error) {
                console.error('Error loading project details:', error);
                if (active) {
                    showToast(reportLoaded
                        ? '職長用の集計を読み込めませんでした。日報の入力と送信はできます。'
                        : 'この現場の日報を読み込めませんでした。電波の良いところで、日付か現場を選び直してください。', reportLoaded ? 'warning' : 'error');
                }
            } finally {
                if (active) setIsLoading(false);
            }
        };
        loadProjectDetails();
        return () => { active = false; };
    }, [selectedProjectId, worker, selectedDate]);

    return { allProjectRecords, dayOvertimeApproval, setDayOvertimeApproval };
}
