import { useConfirm } from '../components/ConfirmProvider';
import { useToast } from '../components/Toast';
import { fetchDayOvertimeApproval } from '../lib/overtimeApprovals';
import { refreshDailyRecordCaches } from '../utils/dailyReportCache';
import { formatBreakSummary, round2, sumOtherProjectsHours } from '../utils/dailyReportCalc';
import { buildExpectedVersions, buildProgressPayload, describeSaveError, isConflictError, isNetworkSaveError } from '../utils/dailyReportSave';
import { buildInsertedIdMap, buildRecordOps, buildSubcontractorOps, hasVanishedCachedRecord, validateDailyReport } from '../utils/dailyReportSubmit';
import { fetchWithCache } from '../utils/offlineCache';
import { submitTargetKey } from '../utils/workerSubmitStatus';
import { fetchSubcontractorRecordsResult, fetchWorkerDailyRecords, saveDailyReport } from './useDailyReport';

/**
 * 作業員画面: 日報の送信。入力を確かめ、日報・進捗・協力業者・承認申請・休憩設定・会社出発時間を
 * 1つのトランザクション（DB 関数 save_daily_report）で保存し、保存後の内容を画面と端末のキャッシュに反映する。
 * 通信エラーのときは、未送信の下書きとして端末に残す。
 *
 * tasks と tasksWithCalculation は同じ配列から作ったものを渡すこと（添字がそろっている前提。設計書 §5.4 ⑥）。
 * @returns {() => Promise<void>} 送信する
 */
export function useDailyReportSubmit({
    worker, selectedProjectId, selectedDate, projects, currentTargetRef,
    tasks, tasksWithCalculation, subcontractors, deletedSubcontractorIds, overtimeReason, timeOverlapWarnings, dispatchForm,
    effectiveBreakDurations, isLoadingBreakSettings, breakSettingsLoadFailed, applySavedBreakSettings, earlyRuleActive,
    dayDeparture, departureInput, departureCalc, thisFirstStart, showDepartureField, isDepartureChanged, departureRowElsewhere, applySavedDeparture,
    recordVersionsRef, rememberRecordVersions, dayOvertimeApproval, setDayOvertimeApproval, loadApprovalNotices, saveDraft, deleteDraft,
    setWorkerDailyAllRecords, setWorkerDailyRecordsKey,
    setIsSaving, setSaveMessage, setSentStamp,
}) {
    const { showToast } = useToast();
    const { confirm } = useConfirm();

    const handleSubmit = async () => {
        if (!selectedProjectId || tasks.length === 0) return;
        
        // 片方未入力・開始と終了が同じ・16時間超・協力業者の人数・会社出発時間のチェック（見つけた順に知らせる）
        const validationErrors = validateDailyReport({
            tasks, tasksWithCalculation, subcontractors, showDepartureField, departureInput, thisFirstStart,
        });
        validationErrors.forEach(message => showToast(message, 'error'));
        if (validationErrors.length > 0) return;

        if (timeOverlapWarnings.length > 0) {
            showToast('時間の重複または不整合の警告が出ています。入力内容を修正してください。', 'error');
            return;
        }

        // 休憩設定を読み終えていない・読めなかったまま送ると、保存済みの休憩がこの画面の値（標準）で上書きされ、
        // 同じ日の他の現場の時間も計算し直される
        if (isLoadingBreakSettings) {
            showToast('休憩設定を読み込み中です。少し待ってから送信してください。', 'warning');
            return;
        }
        if (breakSettingsLoadFailed) {
            const ok = await confirm({
                title: '休憩設定を読み込めていません',
                message: 'この日の休憩設定を読み込めなかったため、標準の休憩で表示しています。このまま送信すると、この日の休憩設定と、他の現場の時間も標準の休憩で計算し直されます。送信しますか？',
                confirmText: '標準の休憩で送信',
                variant: 'danger',
            });
            if (!ok) return;
        }

        setIsSaving(true);
        setSaveMessage('');
        // 送信を始めた作業員・現場・日付。送信中は切り替えられないが、念のため後処理の前に変わっていないか確かめる
        const submitTarget = { workerId: worker.id, projectId: String(selectedProjectId), date: selectedDate };
        const isStillSubmitTarget = () => {
            const current = currentTargetRef.current;
            return current.workerId === submitTarget.workerId
                && current.projectId === submitTarget.projectId
                && current.date === submitTarget.date;
        };
        try {
            const targetDate = selectedDate;
            const project = projects.find(p => p.id === Number(selectedProjectId));
            const isForeman = project && project.foreman_worker_id === worker.id;
            const dailyRecordsForBreakRecalc = await fetchWorkerDailyRecords(worker.name, targetDate);

            // 端末のキャッシュから読んだ行が、サーバーではもう消されていることがある（自分が別の端末で消した・送り直した等）。
            // そのまま送ると「消えていたら追加し直す」処理で消した日報が復活し、二重に計上されるので送信を止める
            if (hasVanishedCachedRecord(tasks, dailyRecordsForBreakRecalc)) {
                showToast('この日の記録が、電波が無い間に別の端末か管理画面で変わっています。日付か現場を選び直して最新の内容を読み込み、入力し直してください。', 'error');
                return;
            }

            // --- 1件ずつの逐次 await（N+1）を避け、操作種別ごとにまとめて実行する ---
            // 空にした既存の枠は削除、時刻のある枠は更新か追加。休憩設定は日単位のため、同じ日に別現場へ保存済みの
            // 時刻付き実績も今の休憩で計算し直して更新に回す（tasks と tasksWithCalculation は添字がそろっている）
            const {
                deleteIds, updateOps, insertPayloads, insertSlotKeys, updateSlotKeys, clearedSlotKeys, otherProjectOvertimeTotals,
            } = buildRecordOps({
                tasks,
                tasksWithCalculation,
                dailyRecords: dailyRecordsForBreakRecalc,
                selectedProjectId,
                projects,
                targetDate,
                breakDurations: effectiveBreakDurations,
                earlyRuleActive,
            });

            // 協力業者（職長のみ）
            const { subcontractorUpdates, subInsertPayloads } = isForeman
                ? buildSubcontractorOps(subcontractors)
                : { subcontractorUpdates: [], subInsertPayloads: [] };

            // 残業承認の同期対象（この現場は理由つき、休憩再計算で残業が変わる他現場は理由を維持）
            // 承認が要るのは、終業後の残業と条件外の早出（作業・会社出発）。条件内の早出は承認申請に含めない。
            // 承認申請の時間は DB が保存済みの日報から求める（ここで求めた値は承認済みが戻るかの判定に使うだけ）
            const overtimeTotal = round2(tasksWithCalculation.reduce(
                (sum, tc) => sum + (Number(tc.total_late) || 0), 0
            ) + departureCalc.earlyUnapprovedHours);
            const overtimeSyncs = [
                { project_id: Number(selectedProjectId), total: overtimeTotal, reason: overtimeReason ?? null },
                ...[...otherProjectOvertimeTotals].map(([projectId, total]) => ({ project_id: Number(projectId), total: round2(total) })),
            ];

            // 読み込んだときの版。他の人が先に直していたら DB が何も保存せずに競合（PT409）で止める
            const expectedVersions = buildExpectedVersions(
                [...deleteIds, ...updateOps.map(op => op.id)], recordVersionsRef.current
            );
            const progressPayload = isForeman ? buildProgressPayload(tasks) : [];

            // 日報・進捗・協力業者・承認申請・休憩設定を1トランザクションで保存する（途中で失敗しても何も保存されない）
            const { insertedIds, remapped, approvalSyncFailed, breakSaved, versions, departure: savedDeparture } = await saveDailyReport({
                worker_name: worker.name,
                worker_id: worker.id,
                project_id: Number(selectedProjectId),
                date: targetDate,
                delete_ids: deleteIds,
                updates: updateOps,
                inserts: insertPayloads,
                expected_versions: expectedVersions,
                progress: progressPayload,
                break_durations: effectiveBreakDurations,
                // 会社出発時間。欄を出していないとき（現場①でない・遠方でない・読み込めていない）や、
                // 読み込んだ値から変えていないときは送らず、保存済みの値に触れない（事務の修正と競合させない）
                ...(showDepartureField && isDepartureChanged ? {
                    departure: {
                        project_id: Number(selectedProjectId),
                        departure_time: departureInput || null,
                        expected_updated_at: dayDeparture.row?.updated_at ?? null,
                    },
                } : {}),
                deleted_subcontractor_ids: isForeman ? deletedSubcontractorIds : [],
                subcontractor_updates: subcontractorUpdates,
                subcontractor_inserts: subInsertPayloads,
                overtime: overtimeSyncs,
                // 時間を入力していない作業項目は日報が保存されないので、作業手当の申請にも含めない
                allowance_task_names: tasksWithCalculation
                    .filter(tc => tc.work_allowance && tc.has_any_input)
                    .map(tc => tc.name),
            });

            // 保存後の出発時間（DB が求めた移動時間を含む）。次の送信の版にもなる
            if (savedDeparture !== undefined) {
                applySavedDeparture(targetDate, savedDeparture, isStillSubmitTarget());
            }
            // 保存後の版（この日の全現場の行）を覚え、次の送信で使う
            if (versions) rememberRecordVersions(Object.entries(versions).map(([id, updatedAt]) => ({ id, updated_at: updatedAt })));
            const sentProgress = new Map(progressPayload.map(p => [p.id, p.progress_percentage]));

            // 返り順は inserts と一致するため id を書き戻す（state は直接書き換えず、新しいオブジェクトで更新する）
            // 元の行が消えていて追加し直した分も、新しい id に差し替える
            const insertedIdByKey = buildInsertedIdMap(insertedIds, insertSlotKeys, remapped, updateSlotKeys);
            if (remapped.length > 0) {
                showToast('管理者側で削除されていた日報があったため、送信内容で登録し直しました。', 'warning');
            }
            if (approvalSyncFailed) {
                showToast('日報は保存しましたが、残業・作業手当の承認申請を更新できませんでした。もう一度送信してください。', 'warning');
            } else if (
                dayOvertimeApproval?.projectId === String(selectedProjectId)
                && dayOvertimeApproval?.date === targetDate
                && dayOvertimeApproval.status === 'approved'
                && overtimeTotal > 0
                && round2(dayOvertimeApproval.approved_hours ?? 0) !== overtimeTotal
            ) {
                // DB 関数 _sync_overtime_approval と同じ判定: 承認済みの時間外が変わると承認待ちに戻る
                showToast('承認済みの時間外が変わったため、もう一度職長の承認待ちになりました。', 'warning');
            }
            // 承認状態とお知らせを取り直す（承認待ちに戻ったお知らせは消える）
            const savedProjectId = String(selectedProjectId);
            fetchDayOvertimeApproval(savedProjectId, worker.name, targetDate)
                .then(approval => setDayOvertimeApproval(current =>
                    // 取り直しの間に別の現場・日付を読み込んでいたら、その状態を上書きしない
                    current && (current.projectId !== savedProjectId || current.date !== targetDate)
                        ? current
                        : { ...approval, projectId: savedProjectId, date: targetDate }
                ))
                .catch(e => {
                    console.error('Refresh overtime approval failed:', e);
                    showToast('日報は保存しましたが、残業の承認状態を読み込めませんでした。画面を読み込み直してください。', 'warning');
                });
            loadApprovalNotices();
            const savedTaskIds = new Set(tasks.map(t => t.id));
            // 送信中に現場・日付・作業員が変わっていたら、送った内容の id を今の入力欄に書き戻さない
            // （同じ作業項目 id の別の日の入力欄に、送った日の record_id が入ってしまうため）
            if (isStillSubmitTarget()) {
                // 送った進捗を DB の値にし、新しい id を書き戻す。キャッシュから読んだ行の印は外す
                dispatchForm({ type: 'SUBMIT_SUCCEEDED', result: { savedTaskIds, insertedIdByKey, clearedSlotKeys, sentProgress } });
            }

            // 協力業者は DB 側で id が振られるため取り直す（仮 id のままだと次の送信で二重に追加される）
            if (isForeman) {
                // 読み込み時と同じキャッシュキーで取り直し、オフライン用のキャッシュも新しい内容にする
                // （以前はキャッシュを更新しておらず、オフラインで開き直すと送信前の内容が出ていた）
                try {
                    const { data: freshSubs, fromCache } = await fetchWithCache(`subcontractor-records-${selectedProjectId}-${targetDate}`,
                        () => fetchSubcontractorRecordsResult(selectedProjectId, targetDate)
                    );
                    if (fromCache) throw new Error('offline');
                    if (isStillSubmitTarget()) {
                        dispatchForm({ type: 'SUBCONTRACTORS_REFRESHED', subcontractors: freshSubs || [] });
                    }
                } catch (e) {
                    console.error('Refresh subcontractors failed:', e);
                    showToast('日報は保存しましたが、協力業者の一覧を取り直せませんでした。画面を開き直してから再度送信してください。', 'warning');
                }
            }

            // 休憩設定は save_daily_report が日報と同じトランザクションで保存した。ここでは端末のキャッシュと画面の状態だけを更新する。
            // （保存されなかった＝想定外の応答なら、未送信のままにしてもう一度送ってもらう）
            let breakSaveFailed = false;
            try {
                if (!breakSaved) throw new Error('休憩設定が保存されませんでした');
                applySavedBreakSettings(targetDate, effectiveBreakDurations, isStillSubmitTarget());
            } catch (e) {
                console.error('Break settings save error:', e);
                breakSaveFailed = true;
                showToast('日報は保存しましたが、休憩設定の保存に失敗しました。もう一度送信してください。', 'warning');
            }

            // リフレッシュ（保存は成功済み。失敗しても保存自体は成功扱いにする）
            let latestDailyRecords = dailyRecordsForBreakRecalc;
            let refreshedDailyRecords = null;
            try {
                latestDailyRecords = await fetchWorkerDailyRecords(worker.name, targetDate);
                refreshedDailyRecords = latestDailyRecords;
                if (isStillSubmitTarget()) {
                    setWorkerDailyAllRecords(latestDailyRecords);
                    setWorkerDailyRecordsKey(`${worker.id}|${targetDate}`);
                }
            } catch (e) {
                console.error('Refresh after submit failed:', e);
                showToast('保存しましたが、一覧の更新に失敗しました。再読み込みしてください。', 'warning');
            }
            // オフライン用のキャッシュも保存後の内容にする（古いまま残すと、オフラインで開き直したとき消した行が出て、送信で復活する）。
            // 休憩の再計算で他の現場の行も変わるので、その日に記録のある現場はすべて書き直す
            const touchedProjectIds = new Set([
                String(selectedProjectId),
                ...dailyRecordsForBreakRecalc.map(r => String(r.project_id)),
                ...latestDailyRecords.map(r => String(r.project_id)),
            ]);
            refreshDailyRecordCaches(worker.id, targetDate, touchedProjectIds, refreshedDailyRecords);

            // 送信は成功しているので、下書きの掃除に失敗しても送信自体はエラーにしない。
            deleteDraft(selectedProjectId, selectedDate, worker.name, worker.id);
            if (isStillSubmitTarget()) {
                // 承認申請や休憩設定の保存に失敗したときは「未送信」のままにして、もう一度送れるようにする
                // （下書きは自動保存が送信後の内容で作り直す）
                dispatchForm({ type: 'UNSAVED_SET', value: approvalSyncFailed || breakSaveFailed });
            }
            // 日報は会社に届いた。送信ボタンの上に「送信済み HH:MM」を出す（未送信が残るときは「未送信」が優先される）
            setSentStamp({ key: submitTargetKey(submitTarget.workerId, submitTarget.projectId, targetDate), at: new Date().toISOString() });

            const breakSummary = formatBreakSummary(effectiveBreakDurations);
            // 描画時の totalDailyHours は送信開始時点の値なので、保存した内容と最新の他現場実績から計算し直す
            const savedDailyHours = tasksWithCalculation.reduce((sum, tc) => sum + (tc.total_hours || 0), 0)
                + departureCalc.travelHours
                + sumOtherProjectsHours(latestDailyRecords, selectedProjectId, targetDate, effectiveBreakDurations)
                + (departureRowElsewhere ? Number(dayDeparture.row.travel_hours) || 0 : 0);
            if (isStillSubmitTarget() && !approvalSyncFailed && !breakSaveFailed) {
                setSaveMessage(`日報を送信しました｜本日合計 ${savedDailyHours.toFixed(1)}h｜休憩 ${breakSummary}`);
                setTimeout(() => setSaveMessage(''), 5000);
            }
        } catch (error) {
            console.error('Submit error:', error);
            if (isNetworkSaveError(error, navigator.onLine)) {
                const saved = saveDraft({
                    workerName: worker.name,
                    workerId: worker.id,
                    selectedProjectId,
                    selectedDate,
                    tasks,
                    subcontractors,
                    deletedSubcontractorIds,
                    breakDurations: effectiveBreakDurations,
                    overtimeReason,
                    departureTime: departureInput,
                });
                if (saved) {
                    showToast('通信エラーが発生したため、未送信の下書きとして保存しました。', 'warning');
                } else {
                    // 端末に保存すらできていない。画面を閉じると入力が消えるので強く警告する。
                    showToast('通信エラーが発生し、下書きの保存にも失敗しました。この画面を閉じずに電波の良いところで再送信してください。', 'error');
                }
            } else if (isConflictError(error)) {
                // 他の人が先に直していた。入力は残したまま、最新の内容を読み込み直してもらう
                showToast(`${describeSaveError(error)}（日付か現場を選び直すと、最新の内容を読み込みます）`, 'error');
            } else {
                showToast(describeSaveError(error), 'error');
            }
        } finally {
            setIsSaving(false);
        }
    };

    return handleSubmit;
}
