import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Loader2, AlertCircle, PlusCircle } from 'lucide-react';
import WorkerAssignmentView from './components/worker/WorkerAssignmentView';
import { latestEndTime, presetTargetSlot } from './components/worker/timePresets';
import DayLeaveSection from './components/worker/DayLeaveSection';
import MyLeaveDialog from './components/paidLeave/MyLeaveDialog';
import { useElementHeight } from './hooks/useElementHeight';
import LoginScreen from './components/auth/LoginScreen';
import ResetPasswordScreen from './components/auth/ResetPasswordScreen';
import { useToast } from './components/Toast';
import { useConfirm } from './components/ConfirmProvider';
import { calculateNinku, getSeasonConfig, formatTimeDisplay, toMinutes, isEarlyRuleActive, getDepartureTarget, getDepartureStandard, calculateDepartureHours } from './utils/workTimeUtils';
import { LEGACY_LEAVE_PROJECT_NAMES, SESSION_KIND } from './utils/constants';
import { writeStorage, removeStorage } from './utils/safeStorage';
import WorkerNoAccessScreen from './components/auth/WorkerNoAccessScreen';
import { getDraftQueue } from './utils/offlineCache';
import { newClientUuid } from './utils/dailyReportSave';
import { isSameDraftTarget, selectNotifiableDrafts, selectWorkerDrafts, isWorkerDraft } from './utils/draftQueueUtils';
import { summarizeForemanProgress } from './utils/projectUtils';
import { useWorkerSession } from './hooks/useWorkerSession';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useWorkerDayRecords } from './hooks/useWorkerDayRecords';
import { useSubcontractorDirectory } from './hooks/useSubcontractorDirectory';
import { useApprovalNotices } from './hooks/useApprovalNotices';
import { useForemanApprovals } from './hooks/useForemanApprovals';
import { useReportPdfExport } from './hooks/useReportPdfExport';
import { useDraftAutosave, useDraftQueue } from './hooks/useDraftQueue';
import { useRestoreCoordinator } from './hooks/useRestoreCoordinator';
import { useDailyBreakSettings } from './hooks/useDailyBreakSettings';
import { useDayDeparture } from './hooks/useDayDeparture';
import { useRecordVersions } from './hooks/useRecordVersions';
import { useProjectReport } from './hooks/useProjectReport';
import { useReportActions } from './hooks/useReportActions';
import { useDailyReportSubmit } from './hooks/useDailyReportSubmit';
import { useDailyReportForm } from './hooks/useDailyReportForm';
import { useTaskDragReorder } from './hooks/useTaskDragReorder';
import { calculateTimeOverlapWarnings } from './utils/timeOverlapUtils';
// ローカルタイムゾーンでの 'YYYY-MM-DD' 生成は dateUtils が持ち主
import { toDateStr } from './utils/dateUtils';
// 作業項目タイルの並び順の保存・適用は taskOrderUtils が持ち主
import { applyTaskOrder } from './utils/taskOrderUtils';
import { useProjectNinku } from './hooks/useProjectNinku';
import { resolveOvertimeApprover } from './utils/siteManagers';
import { formatNinkuRatio } from './utils/ninkuDisplay';
import { sumOtherProjectsHours, calculateTasksWithHours, firstStartOfTasks } from './utils/dailyReportCalc';
import { getSubmitStatus, submitTargetKey, undeliveredReportsLabel } from './utils/workerSubmitStatus';
import StaffWorkerSwitcher from './components/worker/StaffWorkerSwitcher';
import DateNavigator from './components/worker/DateNavigator';
import ApprovalNoticesBanner from './components/worker/ApprovalNoticesBanner';
import DraftQueueBanner from './components/worker/DraftQueueBanner';
import BreakSettingsPanel from './components/worker/BreakSettingsPanel';
import DailySummaryCard from './components/worker/DailySummaryCard';
import EnteredProjectChips from './components/worker/EnteredProjectChips';
import TimeOverlapWarnings from './components/worker/TimeOverlapWarnings';
import ProjectSelector from './components/worker/ProjectSelector';
import ForemanDashboard from './components/worker/ForemanDashboard';
import PendingApprovalList from './components/worker/PendingApprovalList';
import DepartureCard from './components/worker/DepartureCard';
import TaskCard from './components/worker/TaskCard';
import OvertimeReasonCard from './components/worker/OvertimeReasonCard';
import SubcontractorSection from './components/worker/SubcontractorSection';
import SubmitFooter from './components/worker/SubmitFooter';
import PasswordChangeDialog from './components/worker/PasswordChangeDialog';
import OfflineBanner from './components/worker/OfflineBanner';
import WorkerHeader from './components/worker/WorkerHeader';
import NextAssignmentCard from './components/worker/NextAssignmentCard';
import { useLeaveNotices } from './hooks/usePaidLeave';

const WorkerApp = () => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    // 起動時の読み込み中・現場の読み込み中・作業項目の追加中で共用する（どれか1つでも読み込み中なら true）
    const [isLoading, setIsLoading] = useState(true);
    const [selectedProjectId, setSelectedProjectId] = useState('');
    const { draftQueue, setDraftQueue, saveDraft, deleteDraft, deleteWorkerDrafts, deleteAllDrafts } = useDraftQueue();
    const {
        isAuthLoading, isAuthenticated, isPasswordRecovery, signOut, sessionKind, currentWorker, authUserId,
        isPersonalWorker, isStaff, projectStorageKey,
        workers, assignmentWorkers, workerDirectory, projects, earlyRuleStartDate,
        loggedInWorker, loggedInWorkerRef, switchWorker, clearWorker,
    } = useWorkerSession({ setIsLoading, setDraftQueue, setSelectedProjectId });
    const [showPasswordChange, setShowPasswordChange] = useState(false);
    // 「休み」画面（有給・振休の入り口。docs/specs/paid-leave.md §11）。null で閉じている。date は最初に開く日
    const [leaveDialog, setLeaveDialog] = useState(null);
    // 「休み」画面で保存したら、日報の「この日の休み」を読み直す
    const [leaveRefreshKey, setLeaveRefreshKey] = useState(0);
    // 画面の下に固定した送信欄の高さ。完了メッセージなどで高さが変わっても、本文の最後が隠れないよう下を空ける
    const [submitFooterRef, submitFooterHeight] = useElementHeight();

    // 日報の入力フォーム。値の変え方と未送信の印の付け方は utils/dailyReportForm.ts にまとめてある
    const {
        tasks, subcontractors, deletedSubcontractorIds, overtimeReason, hasUnsavedChanges, dispatchForm, reorderTasks: reorderFormTasks,
    } = useDailyReportForm();
    const setHasUnsavedChanges = (value) => dispatchForm({ type: 'UNSAVED_SET', value });
    const [isSaving, setIsSaving] = useState(false);
    // 送信中は作業員・現場・日付の切替や入力欄の入れ替えをさせない。送信後の処理（id の書き戻し・協力業者・一覧）が
    // 切り替え後の画面に混ざり、別の日の記録を書き換えることがあったため
    const blockWhileSaving = () => {
        if (!isSaving) return false;
        showToast('送信中です。送信が終わるまでお待ちください。', 'warning');
        return true;
    };
    const [saveMessage, setSaveMessage] = useState('');
    // 送信済みの記録（どの作業員・現場・日付を、いつ送ったか）。送信ボタンの上の「送信済み HH:MM」に使う
    const [sentStamp, setSentStamp] = useState(null);

    // 選んだ現場の「消化人工/目標人工」（ログイン後、現場を選んだらその1現場だけ取得する）
    const selectedNinkuProjectIds = useMemo(
        () => (selectedProjectId ? [Number(selectedProjectId)] : []),
        [selectedProjectId]
    );
    const handleNinkuLoadError = useCallback(() => {
        showToast('この現場の消化人工・目標人工を取得できませんでした', 'error');
    }, [showToast]);
    const { ninkuByProject } = useProjectNinku({
        projectIds: selectedNinkuProjectIds,
        delayMs: 0,
        enabled: !!loggedInWorker && selectedNinkuProjectIds.length > 0,
        onError: handleNinkuLoadError
    });

    // 下請け会社マスタ（日報の協力業者入力で選ぶ）。空のときは従来どおり会社名を手入力する
    const subcontractorDirectory = useSubcontractorDirectory(loggedInWorker);
    const isOnline = useOnlineStatus({
        enabled: !isAuthLoading && isAuthenticated,
        onOnline: () => {
            // 他の作業員の下書きは数えない（共有端末で他人の下書きを知らせない）
            const queued = selectWorkerDrafts(getDraftQueue(), loggedInWorkerRef.current.name, loggedInWorkerRef.current.id);
            if (queued.length > 0) {
                showToast(`通信が回復しました。${undeliveredReportsLabel(queued.length)}があります。「開いて送る」から内容を確認して送信してください。`, 'warning');
            }
        },
    });
    // 「休み」に付ける目印（承認のお願い・承認の結果。docs/specs/paid-leave.md §14）。ログインしている社員本人の分
    const leaveNotices = useLeaveNotices({ enabled: isOnline && !!authUserId });
    // 下書きの復元と、現場・日付の切替に伴う読み込みの受け渡し
    const restore = useRestoreCoordinator();
    const { recordVersionsRef, rememberRecordVersions } = useRecordVersions();
    const [selectedDate, setSelectedDate] = useState(() => toDateStr(new Date()));
    // いま表示している作業員・現場・日付。送信の await の後で、送信を始めた対象と同じかを確かめるために使う
    const currentTargetRef = useRef({ workerId: null, projectId: '', date: '' });
    useEffect(() => {
        currentTargetRef.current = { workerId: loggedInWorker?.id ?? null, projectId: String(selectedProjectId), date: selectedDate };
    }, [loggedInWorker, selectedProjectId, selectedDate]);

    // 配置表（全画面・閲覧専用）の表示状態
    const [showAssignmentChart, setShowAssignmentChart] = useState(false);

    // その日の全現場の実績
    const {
        records: workerDailyAllRecords, setRecords: setWorkerDailyAllRecords,
        recordsKey: workerDailyRecordsKey, setRecordsKey: setWorkerDailyRecordsKey,
    } = useWorkerDayRecords({ worker: loggedInWorker, date: selectedDate, rememberRecordVersions });

    // その日の休憩設定（現場をまたいで共有する）
    const {
        breakSettings, defaultBreakDurations, effectiveBreakDurations, isLoadingBreakSettings, breakSettingsLoadFailed,
        isBreakSettingsExpanded, setIsBreakSettingsExpanded, changeBreakDuration, restoreBreakSettings, applySavedBreakSettings,
    } = useDailyBreakSettings({ worker: loggedInWorker, date: selectedDate, restore });
    // 会社出発時間（遠方の現場の早出）
    const {
        dayDeparture, departureInput, setDepartureInput, restoreDeparture, applySavedDeparture, reloadDeparture,
    } = useDayDeparture({ worker: loggedInWorker, date: selectedDate, projectId: selectedProjectId });

    // 旧来の有給用の現場は、その日に入力済みのとき（チップから過去分を開いたとき）だけ選べる。
    // 端末保存から復元した場合などで、入力の無い日に選ばれたままなら選択を外す
    useEffect(() => {
        const project = projects.find(p => String(p.id) === String(selectedProjectId));
        if (!project || !LEGACY_LEAVE_PROJECT_NAMES.includes(project.name)) return;
        // その日の実績を読み込み終えるまでは判定しない（読み込み中は空なので、入力済みの日でも選択が外れてしまう）
        if (!loggedInWorker || workerDailyRecordsKey !== `${loggedInWorker.id}|${selectedDate}`) return;
        if (workerDailyAllRecords.some(r => String(r.project_id) === String(project.id))) return;
        setSelectedProjectId('');
        removeStorage(projectStorageKey);
    }, [projects, selectedProjectId, workerDailyAllRecords, workerDailyRecordsKey, loggedInWorker, selectedDate, projectStorageKey]);

    // 選んだ現場・日付の日報を読み込み、入力フォームに入れる
    const { allProjectRecords, dayOvertimeApproval, setDayOvertimeApproval } = useProjectReport({
        worker: loggedInWorker, selectedProjectId, selectedDate, projects, restore, dispatchForm, rememberRecordVersions,
        setIsLoading, setSaveMessage, setSentStamp,
    });

    // 本人がまだ確認していない「承認されました」のお知らせ
    const { approvalNotices, isAcknowledging, loadApprovalNotices, handleAcknowledgeNotices } =
        useApprovalNotices({ worker: loggedInWorker, workerRef: loggedInWorkerRef });
    // 職長・現場管理者 1 番目の人が承認する申請
    const {
        pendingApprovals, pendingManagerApprovals, approvingId, loadPendingApprovals, handleApproveOvertime,
        pendingAllowanceApprovals, approvingAllowanceId, loadPendingAllowanceApprovals, handleApproveWorkAllowance,
    } = useForemanApprovals({ worker: loggedInWorker, projects, workerDirectory, onApproved: loadApprovalNotices });

    // 担当者（代理入力）: 入力する作業員を切り替える
    const handleSwitchWorker = async (workerId) => {
        if (blockWhileSaving()) return;
        const next = workers.find(w => String(w.id) === String(workerId));
        if (!next || String(next.id) === String(loggedInWorker?.id)) return;
        if (hasUnsavedChanges && !(await confirm({
            title: '作業員の切り替え',
            message: `未送信の入力データがあります。入力内容を破棄して${next.name}さんに切り替えますか？`,
            confirmText: '破棄して切替',
            variant: 'danger',
        }))) return;
        // 切り替え前に予約された自動保存が、切り替え後の作業員の下書きとして書かれないようにする
        cancelScheduledAutosave();
        // 破棄を選んだので、いまの作業員・現場・日付の自動保存も消す
        if (hasUnsavedChanges) discardCurrentAutosave();
        dispatchForm({ type: 'RESET' });
        switchWorker(next);
    };

    // 作業員の個人アカウントのログアウト。消すのは自分の未送信の下書きだけ（docs/specs/worker-login.md §4.2）
    const handlePersonalLogout = async () => {
        const ownDrafts = selectWorkerDrafts(getDraftQueue(), loggedInWorker?.name, loggedInWorker?.id).length;
        const ok = await confirm({
            title: 'ログアウト',
            message: ownDrafts > 0
                ? `未送信の下書きが${ownDrafts}件あります。ログアウトすると下書きは削除されます。ログアウトしますか？`
                : (hasUnsavedChanges ? '未送信の入力データがあります。破棄してログアウトしますか？' : 'ログアウトしますか？'),
            confirmText: 'ログアウト',
            variant: ownDrafts > 0 || hasUnsavedChanges ? 'danger' : 'primary',
        });
        if (!ok) return;
        if (loggedInWorker) deleteWorkerDrafts(loggedInWorker);
        setHasUnsavedChanges(false);
        removeStorage(projectStorageKey);
        clearWorker();
        await signOut();
    };

    // 担当者のログアウト。代理入力で作った下書きは複数の作業員にまたがるので、この端末の下書きをすべて消す
    // （共有端末でログアウト後に他人の下書きが残らないように）
    const handleStaffLogout = async () => {
        const pendingDrafts = getDraftQueue().length;
        const ok = await confirm({
            title: 'ログアウト',
            message: pendingDrafts > 0
                ? `この端末に未送信の下書きが${pendingDrafts}件あります。ログアウトすると下書きは削除されます。ログアウトしますか？`
                : (hasUnsavedChanges ? '未送信の入力データがあります。破棄してログアウトしますか？' : 'ログアウトしますか？'),
            confirmText: 'ログアウト',
            variant: pendingDrafts > 0 || hasUnsavedChanges ? 'danger' : 'primary',
        });
        if (!ok) return;
        setHasUnsavedChanges(false);
        removeStorage(projectStorageKey);
        deleteAllDrafts();
        clearWorker();
        await signOut();
    };

    const handleLogout = () => (isPersonalWorker ? handlePersonalLogout() : handleStaffLogout());

    // 日報出力の休憩設定を読めるか（RLS: 担当者は全員、作業員の個人アカウントは本人だけ）
    const canReadReportBreakSettings = isStaff
        || (isPersonalWorker && String(loggedInWorker?.id ?? '') === String(currentWorker?.id ?? ''));

    const { isExportingPDF, isDownloadingPDF, handleExportReportPDF, handleDownloadReportPDF } = useReportPdfExport({
        worker: loggedInWorker, selectedDate, projects, canReadBreakSettings: canReadReportBreakSettings,
    });

    // ========== タスク操作 ==========
    const updateTaskField = (taskId, field, value) => dispatchForm({ type: 'TASK_FIELD_CHANGED', taskId, field, value });

    // 作業項目タイルの並び替え（作業名を長押し＋ドラッグ）
    const reorderTasks = useCallback(
        (fromId, toId) => reorderFormTasks(fromId, toId, selectedProjectId),
        [reorderFormTasks, selectedProjectId]
    );

    const { draggingTaskId, dragOverTaskId, handleTaskHandlePointerDown } = useTaskDragReorder(reorderTasks);

    const updateSlotField = (taskId, slotId, field, value) => dispatchForm({ type: 'SLOT_FIELD_CHANGED', taskId, slotId, field, value });

    // 時刻のワンタップ入力（定時・午前・午後・前の続き。docs/roadmap.md P1-4）。
    // 入れる先はその作業の空いている時間帯（無ければ最後の時間帯）。管理者が時間数だけで入れた行は入れる先にせず、
    // それしか無ければ新しい時間帯を足して入れる（presetTargetSlot）
    const applyTimePreset = (task, start, end) => {
        const target = presetTargetSlot(task);
        let slotId = target?.slot_id;
        if (!slotId) {
            slotId = `new-${Date.now()}`;
            dispatchForm({ type: 'SLOT_ADDED', taskId: task.id, slotId });
        }
        updateSlotField(task.id, slotId, 'start_time', start);
        updateSlotField(task.id, slotId, 'end_time', end);
    };
    // 「前の続き」の開始時刻＝その日のほかの時間帯のうち、いちばん遅い終了時刻
    const previousEndFor = (task) => {
        const target = presetTargetSlot(task);
        return latestEndTime(tasks.flatMap(x => x.time_slots).filter(sl => sl.slot_id !== target?.slot_id));
    };

    const addTimeSlot = (taskId) => dispatchForm({ type: 'SLOT_ADDED', taskId, slotId: `new-${Date.now()}` });

    const removeTimeSlot = (taskId, slotId, recordId) =>
        dispatchForm({ type: 'SLOT_REMOVED', taskId, slotId, recordId, emptySlotId: `new-${Date.now()}` });

    // 仮 id に UUID を使い、保存時にそのまま DB の id にする（応答が届かず再送しても二重登録にならない）
    const addSubcontractor = () => dispatchForm({ type: 'SUBCONTRACTOR_ADDED', id: 'temp-' + newClientUuid() });
    const updateSubcontractor = (id, field, value) => dispatchForm({ type: 'SUBCONTRACTOR_CHANGED', id, field, value });
    const removeSubcontractor = (id) => dispatchForm({ type: 'SUBCONTRACTOR_REMOVED', id });

    // ========== 自動保存 (オートセーブ) ==========
    const cancelScheduledAutosave = useDraftAutosave({
        enabled: hasUnsavedChanges, saveDraft, worker: loggedInWorker, selectedProjectId, selectedDate,
        tasks, subcontractors, deletedSubcontractorIds, breakSettings, overtimeReason, departureInput,
    });

    // ========== 時間自動計算 (各タスク×各スロット) ==========
    // 早出の新しいルール（docs/specs/early-overtime-travel.md）。適用開始日以降は、現場の条件の内側だけが承認不要の早出
    const earlyRuleActive = isEarlyRuleActive(selectedDate, earlyRuleStartDate);
    const selectedProjectInfo = projects.find(p => String(p.id) === String(selectedProjectId));
    const selectedAllowedStart = selectedProjectInfo?.work_start_allowed_time ? formatTimeDisplay(selectedProjectInfo.work_start_allowed_time) : null;
    // 時間数だけの行は保存済みの時間数で数える。slotCalcs[j] は time_slots[j] に対応する
    const tasksWithCalculation = useMemo(
        () => calculateTasksWithHours(tasks, selectedDate, effectiveBreakDurations, { active: earlyRuleActive, allowedStart: selectedAllowedStart }),
        [tasks, selectedDate, effectiveBreakDurations, earlyRuleActive, selectedAllowedStart]
    );

    // ========== 会社出発時間（遠方の現場の早出） ==========
    // 現場①（その日のいちばん早い開始の現場）のときだけ欄を出す
    const thisFirstStart = firstStartOfTasks(tasks);
    const otherFirstStart = workerDailyAllRecords.reduce((first, r) => {
        if (String(r.project_id) === String(selectedProjectId) || !r.start_time) return first;
        const start = formatTimeDisplay(r.start_time);
        return first === null || toMinutes(start) < toMinutes(first) ? start : first;
    }, null);
    const isFirstSite = thisFirstStart
        ? (otherFirstStart === null || toMinutes(thisFirstStart) < toMinutes(otherFirstStart))
        : otherFirstStart === null;
    // 出発の基準。工事基本設定の実際の出発時間があればそれ、なければ目安（遠方でない現場は null）
    const selectedActualDeparture = selectedProjectInfo?.actual_departure_time ? formatTimeDisplay(selectedProjectInfo.actual_departure_time) : null;
    const departureTarget = getDepartureStandard(selectedProjectInfo?.travel_minutes, selectedAllowedStart, selectedActualDeparture);
    const isDepartureTargetActual = !!selectedActualDeparture && departureTarget !== getDepartureTarget(selectedProjectInfo?.travel_minutes, selectedAllowedStart);
    const departureRowHere = !!dayDeparture.row && String(dayDeparture.row.project_id) === String(selectedProjectId);
    const departureRowElsewhere = !!dayDeparture.row && !departureRowHere;
    const isDepartureKeyCurrent = dayDeparture.key === `${loggedInWorker?.id}|${selectedDate}`;
    const showDepartureField = earlyRuleActive && dayDeparture.loaded && isDepartureKeyCurrent
        && ((!!departureTarget && isFirstSite) || departureRowHere);
    const departureCalc = calculateDepartureHours(
        showDepartureField ? departureInput : '', thisFirstStart, selectedDate,
        selectedProjectInfo?.travel_minutes, selectedAllowedStart, effectiveBreakDurations, earlyRuleActive, selectedActualDeparture
    );
    // 読み込んだ出発時間（この現場のもの）から入力欄が変わったか。変わっていなければ送信で出発時間に触れない
    const loadedDepartureInput = departureRowHere ? formatTimeDisplay(dayDeparture.row.departure_time) : '';
    const isDepartureChanged = departureInput !== loadedDepartureInput;
    const isDepartureBeforeTarget = !!(showDepartureField && departureInput && departureTarget
        && toMinutes(departureInput) < toMinutes(departureTarget));

    // 時間帯ラップ（重複）チェック。
    // 判定ロジックは timeOverlapUtils に切り出してユニットテストで固定済み。
    const timeOverlapWarnings = useMemo(
        () => calculateTimeOverlapWarnings({
            tasks,
            dailyRecords: workerDailyAllRecords,
            projects,
            selectedProjectId,
        }),
        [workerDailyAllRecords, tasks, selectedProjectId, projects]
    );

    // 現在編集中の 現場+日付 のドラフトは「入力中の自動保存」であり、
    // ユーザーが今まさに見ている内容そのものなので通知不要。
    // 通信エラーで保存された下書き、または他の現場/日付の未送信下書きのみを通知対象とする。
    const notifiableDraftQueue = useMemo(
        () => selectNotifiableDrafts(
            selectWorkerDrafts(draftQueue, loggedInWorker?.name, loggedInWorker?.id),
            selectedProjectId, selectedDate, loggedInWorker?.name, loggedInWorker?.id,
            // 入力欄が DB の内容のまま（開き直した直後など）なら、同じ 現場+日付 の自動保存も知らせる
            hasUnsavedChanges
        ),
        [draftQueue, selectedProjectId, selectedDate, loggedInWorker, hasUnsavedChanges]
    );

    // ========== ドラフト（オフライン下書き）操作 ==========
    const handleRestoreDraft = async (draft) => {
        if (blockWhileSaving()) return;
        // 念のため、他の作業員の下書きは復元しない（一覧には本人の分しか出さない）
        if (!loggedInWorker || !isWorkerDraft(draft, loggedInWorker.name, loggedInWorker.id)) return;
        const ok = await confirm({
            title: '下書きの復元',
            message: '下書きを復元しますか？（現在の入力内容は上書きされます）',
            confirmText: '復元する',
            variant: 'primary',
        });
        if (!ok) return;
        // 読み込み中の応答や、現場・日付の切替に伴う再読み込みで復元内容が上書きされないようにする
        // 理由を持たない古い下書きでは、切替先の現場の理由を DB から読む（hasReason）
        restore.begin(draft, selectedProjectId, selectedDate);
        setSelectedProjectId(draft.selectedProjectId);
        setSelectedDate(draft.selectedDate);
        dispatchForm({
            type: 'RESTORED_FROM_DRAFT',
            tasks: applyTaskOrder(draft.tasks || [], draft.selectedProjectId),
            subcontractors: draft.subcontractors || [],
            deletedSubcontractorIds: draft.deletedSubcontractorIds || [],
            // 古い下書きには理由が無い。その場合は入力欄の理由をそのまま残す
            reason: typeof draft.overtimeReason === 'string' ? draft.overtimeReason : undefined,
        });
        restoreBreakSettings(draft.selectedDate, draft.breakDurations);
        restoreDeparture(draft);
        showToast('下書きを復元しました。内容を確認し「実績を送信」ボタンを押してください。', 'success');
    };

    // 「破棄して切替／移動」を選んだときに、いまの 現場+日付 の自動保存も消す。
    // 残すと、元の現場・日付に戻ったときに「送信前の入力があります」と出て、捨てたはずの入力が戻って見える。
    // 通信エラーで退避した下書き（isAutoSaved でないもの）は送れていない記録なので残す。
    const discardCurrentAutosave = () => {
        // 予約済みの自動保存が、破棄した入力を書き戻さないようにする
        cancelScheduledAutosave();
        if (!loggedInWorker || !selectedProjectId) return;
        // state の draftQueue は確認ダイアログを開く前のもの。開いている間（入力の 1 秒後）に
        // 自動保存が書かれていることがあるので、localStorage の最新のキューから探す
        const current = getDraftQueue().find(d => d.isAutoSaved
            && isSameDraftTarget(d, selectedProjectId, selectedDate, loggedInWorker.name, loggedInWorker.id));
        if (!current) return;
        if (!deleteDraft(selectedProjectId, selectedDate, loggedInWorker.name, loggedInWorker.id)) {
            showToast('下書きの破棄を保存できませんでした。次回起動時に復活する可能性があります。', 'error');
        }
    };

    const handleDiscardDraft = async (draft) => {
        const ok = await confirm({
            title: '下書きの破棄',
            message: '未送信の下書きを本当に破棄しますか？',
            confirmText: '破棄する',
        });
        if (!ok) return;
        if (!deleteDraft(draft.selectedProjectId, draft.selectedDate, draft.workerName, draft.workerId)) {
            showToast('下書きの破棄を保存できませんでした。次回起動時に復活する可能性があります。', 'error');
        }
    };

    const updateDailyBreakDuration = (index, duration) => {
        changeBreakDuration(index, duration);
        setHasUnsavedChanges(true);
    };

    // ========== 前回の作業のコピー・作業項目の追加・入力済み現場の削除 ==========
    const { isCopyingPreviousDay, handleCopyPreviousDay, handleAddNewTask, handleDeleteProjectRecords } = useReportActions({
        worker: loggedInWorker, selectedProjectId, selectedDate, projects, tasks, hasUnsavedChanges, draftQueue, dispatchForm,
        blockWhileSaving, cancelScheduledAutosave, deleteDraft, reloadDeparture, setIsLoading, setSentStamp, setWorkerDailyAllRecords,
        loadPendingApprovals, loadPendingAllowanceApprovals,
    });

    // ========== 送信 ==========
    const handleSubmit = useDailyReportSubmit({
        worker: loggedInWorker, selectedProjectId, selectedDate, projects, currentTargetRef,
        // 入力
        tasks, tasksWithCalculation, subcontractors, deletedSubcontractorIds, overtimeReason, timeOverlapWarnings, dispatchForm,
        // 休憩・会社出発時間
        effectiveBreakDurations, isLoadingBreakSettings, breakSettingsLoadFailed, applySavedBreakSettings, earlyRuleActive,
        dayDeparture, departureInput, departureCalc, thisFirstStart, showDepartureField, isDepartureChanged, departureRowElsewhere, applySavedDeparture,
        // 版・承認・下書き・その日の実績
        recordVersionsRef, rememberRecordVersions, dayOvertimeApproval, setDayOvertimeApproval, loadApprovalNotices, saveDraft, deleteDraft,
        setWorkerDailyAllRecords, setWorkerDailyRecordsKey,
        // 送信の状態
        setIsSaving, setSaveMessage, setSentStamp,
    });

    if (isAuthLoading) {
        return <div className="min-h-screen flex items-center justify-center bg-slate-100"><Loader2 className="w-12 h-12 text-blue-500 animate-spin" /></div>;
    }

    if (isPasswordRecovery) {
        return <ResetPasswordScreen />;
    }

    if (!isAuthenticated) {
        return <LoginScreen title="作業日報システム" subtitle="ログイン" />;
    }

    // 閲覧用の共有アカウント・退職者・どこにも紐付かないログインは使えない
    if (sessionKind === SESSION_KIND.OTHER) {
        return <WorkerNoAccessScreen title="作業日報システム" onSignOut={signOut} />;
    }

    // 初めてのオフライン起動で、まだ誰のログインか分からない。本人を決められないので入力させない
    if (sessionKind === SESSION_KIND.UNKNOWN) {
        return (
            <WorkerNoAccessScreen
                title="作業日報システム"
                onSignOut={signOut}
                message="初めて開くときは、通信がつながっている必要があります。通信のよい場所で開き直してください。"
                onRetry={() => window.location.reload()}
            />
        );
    }

    if (!loggedInWorker) {
        if (isLoading || isPersonalWorker) {
            return <div className="min-h-screen flex items-center justify-center bg-slate-100"><Loader2 className="w-12 h-12 text-blue-500 animate-spin" /></div>;
        }
        // 担当者で、日報を入力できる作業員が名簿に1人もいない
        return (
            <WorkerNoAccessScreen
                title="作業日報システム"
                onSignOut={signOut}
                message="日報を入力できる作業員が登録されていません。管理画面の従業員管理で作業員を登録してください。"
            />
        );
    }

    // ========== メイン画面 ==========
    // 担当者が他の作業員の日報を入力している（代理モード）。担当者兼作業員が自分の日報を書くときは代理ではない
    const isProxyMode = sessionKind === SESSION_KIND.STAFF && String(loggedInWorker.id) !== String(currentWorker?.id ?? '');
    const activeProject = projects.find(p => p.id === Number(selectedProjectId));
    const isForeman = activeProject && activeProject.foreman_worker_id === loggedInWorker.id;
    // この人の残業を誰が承認するか（残業の理由の欄に出す）
    const overtimeApprover = resolveOvertimeApprover(activeProject, workerDirectory, loggedInWorker.name);
    const seasonConfig = getSeasonConfig(selectedDate);

    // 会社出発からの移動時間は、この現場（現場①）の時間・人工に入れる
    const totalInputHours = tasksWithCalculation.reduce((s, t) => s + (t.total_hours || 0), 0) + departureCalc.travelHours;
    // 理由の入力欄は、承認が要る時間外（終業後の残業 + 条件外の早出）を対象にする
    const totalInputOvertimeHours = tasksWithCalculation.reduce((s, t) => s + (t.total_late || 0), 0) + departureCalc.earlyUnapprovedHours;
    const totalInputEarlyUnapprovedHours = tasksWithCalculation.reduce((s, t) => s + (t.total_early_unapproved || 0), 0) + departureCalc.earlyUnapprovedHours;
    const currentSiteNinku = calculateNinku(totalInputHours, selectedDate);
    const selectedProjectNinku = ninkuByProject[Number(selectedProjectId)];
    const selectedProjectNinkuLabel = selectedProjectNinku
        ? formatNinkuRatio(selectedProjectNinku.consumedNinku, selectedProjectNinku.targetNinku)
        : '';

    const otherProjectsHours = sumOtherProjectsHours(workerDailyAllRecords, selectedProjectId, selectedDate, effectiveBreakDurations)
        + (departureRowElsewhere ? Number(dayDeparture.row.travel_hours) || 0 : 0);
    const totalDailyHours = totalInputHours + otherProjectsHours;

    let foremanSummary = null;
    if (isForeman) {
        // ProjectTasks の snake_case 形を共通コアの {target, actual, progress} 形に正規化する
        const items = tasks.map(t => ({
            target: Number(t.target_hours) || 0,
            actual: allProjectRecords.filter(r => r.project_task_id === t.id).reduce((s, r) => s + Number(r.hours), 0),
            progress: t.progress_percentage || 0,
        }));
        foremanSummary = summarizeForemanProgress(items);
    }

    const seasonLabel = seasonConfig.label;
    // 送信状態（送信中／未送信／送信済み HH:MM）。送信済みは、いま表示している作業員・現場・日付のものだけ出す
    const submitStatus = getSubmitStatus({
        isSaving,
        hasUnsavedChanges,
        sentStamp,
        currentKey: submitTargetKey(loggedInWorker.id, selectedProjectId, selectedDate),
    });
    const scheduledStartStr = `${Math.floor(seasonConfig.scheduledStart / 60)}:${String(seasonConfig.scheduledStart % 60).padStart(2, '0')}`;
    const scheduledEndStr = `${Math.floor(seasonConfig.scheduledEnd / 60)}:${String(seasonConfig.scheduledEnd % 60).padStart(2, '0')}`;

    // 本日サマリーに出す承認待ちの件数。
    // 管理者の承認待ちは、今開いている現場に関係なく出す（応援で入る元請けの現場はふだん開いていないことがある）
    const approvalsWaiting = (isForeman ? pendingApprovals.length + pendingAllowanceApprovals.length : 0) + pendingManagerApprovals.length;

    // 現場を切り替える。未送信の入力があれば、破棄してよいか確認する
    const selectProject = async (projectId) => {
        if (blockWhileSaving()) return;
        if (hasUnsavedChanges && !(await confirm({
            title: '現場の切り替え',
            message: '未送信の入力データがあります。入力内容を破棄して現場を切り替えますか？',
            confirmText: '破棄して切替',
        }))) return;
        if (hasUnsavedChanges) discardCurrentAutosave();
        setHasUnsavedChanges(false);
        setSelectedProjectId(projectId);
        writeStorage(projectStorageKey, projectId);
    };

    // 会社出発時間を変えたら未送信にする
    const changeDeparture = (value) => {
        setDepartureInput(value);
        setHasUnsavedChanges(true);
    };

    const taskActions = { updateTaskField, updateSlotField, applyTimePreset, addTimeSlot, removeTimeSlot, handleTaskHandlePointerDown };

    // 作業日を切り替える。未送信の入力があれば、破棄してよいか確認する
    const changeSelectedDate = async (nextDate) => {
        if (!nextDate || nextDate === selectedDate) return;
        if (blockWhileSaving()) return;
        if (hasUnsavedChanges && !(await confirm({
            title: '別の日に移動',
            message: '未送信の入力データがあります。破棄して別の日に移動しますか？',
            confirmText: '破棄して移動',
        }))) return;
        if (hasUnsavedChanges) discardCurrentAutosave();
        setHasUnsavedChanges(false);
        setSelectedDate(nextDate);
    };

    return (
        <div className="min-h-screen bg-slate-100 font-sans text-slate-900 pb-24"
            style={submitFooterHeight > 0 ? { paddingBottom: submitFooterHeight } : undefined}>
            {/* 青いヘッダーと作業日の切替を1つの固定ブロックにする。
                ヘッダーのボタンが折り返して高さが変わっても、日付の行がずれたり隠れたりしない。
                メニューが送信欄（z-40）の下に隠れないよう、それより上に重ねる（ダイアログの z-50 よりは下） */}
            <div className="sticky top-0 z-[45] shadow-md">
            <WorkerHeader
                workerName={loggedInWorker.name}
                undeliveredCount={notifiableDraftQueue.length}
                // 代理入力中は代理先の休みを開くので、自分あての目印は出さない
                leaveNotice={!isProxyMode && leaveNotices.total > 0 ? leaveNotices : null}
                onOpenLeave={isOnline ? () => {
                    if (!isProxyMode) leaveNotices.markSeen();
                    setLeaveDialog({ date: null });
                } : null}
                onOpenAssignmentChart={() => setShowAssignmentChart(true)}
                onExportReport={handleExportReportPDF}
                isExportingReport={isExportingPDF}
                onDownloadPdf={handleDownloadReportPDF}
                isDownloadingPdf={isDownloadingPDF}
                onChangePassword={isPersonalWorker ? () => setShowPasswordChange(true) : null}
                onLogout={handleLogout}
            />
            {/* 電波が無いときの帯（ヘッダーと一緒に画面上部に固定する） */}
            {!isOnline && <OfflineBanner />}
            {/* 担当者: 入力する作業員の切り替え（本人以外なら代理入力の帯として目立たせる） */}
            {isStaff && (
                <StaffWorkerSwitcher worker={loggedInWorker} workers={workers} isProxyMode={isProxyMode} disabled={isSaving} onSwitch={handleSwitchWorker} />
            )}
            <DateNavigator date={selectedDate} disabled={isSaving} onChange={changeSelectedDate} />
            </div>

            <main className="p-4 max-w-lg mx-auto">
                {approvalNotices.length > 0 && (
                    <ApprovalNoticesBanner notices={approvalNotices} projects={projects} isProxyMode={isProxyMode}
                        isAcknowledging={isAcknowledging} onAcknowledge={handleAcknowledgeNotices} />
                )}
                {notifiableDraftQueue.length > 0 && (
                    <DraftQueueBanner drafts={notifiableDraftQueue} projects={projects} worker={loggedInWorker}
                        selectedProjectId={selectedProjectId} selectedDate={selectedDate} disabled={isSaving}
                        onRestore={handleRestoreDraft} onDiscard={handleDiscardDraft} />
                )}

                {/* 明日の現場。代理入力中と、配置表に出さない人には出さない */}
                {!isProxyMode && loggedInWorker.show_in_assignment !== false && (
                    <NextAssignmentCard
                        worker={loggedInWorker}
                        workers={assignmentWorkers}
                        refreshKey={leaveRefreshKey}
                        onOpenChart={() => setShowAssignmentChart(true)}
                    />
                )}

                <div className="mb-6">
                    <div className="flex items-center gap-2 mb-2">
                        <span className={`text-xs font-bold px-2 py-1 rounded-full ${seasonLabel === '夏季' ? 'bg-orange-100 text-orange-700' : 'bg-blue-100 text-blue-700'}`}>{seasonLabel}</span>
                        <span className="text-xs font-bold text-slate-400">定時 {scheduledStartStr}〜{scheduledEndStr}</span>
                    </div>

                    <BreakSettingsPanel breaks={seasonConfig.breaks} durations={effectiveBreakDurations} defaultDurations={defaultBreakDurations}
                        expanded={isBreakSettingsExpanded} onToggle={() => setIsBreakSettingsExpanded(value => !value)}
                        disabled={isLoadingBreakSettings || isSaving} onChange={updateDailyBreakDuration} />

                    {/* 本日サマリー */}
                    <DailySummaryCard records={workerDailyAllRecords} totalHours={totalDailyHours} date={selectedDate} approvalsWaiting={approvalsWaiting} />

                    {/* 入力済み現場の表示 */}
                    <EnteredProjectChips records={workerDailyAllRecords} projects={projects} selectedProjectId={selectedProjectId}
                        disabled={isSaving} onSelect={selectProject} onDelete={handleDeleteProjectRecords} />

                    {/* 時間帯重複の警告 */}
                    {timeOverlapWarnings.length > 0 && (
                        <TimeOverlapWarnings warnings={timeOverlapWarnings} />
                    )}

                    {/* この日の休み（有給・振休）の 1 行。入力は「休み」画面で、ここからその日で開く */}
                    <DayLeaveSection worker={loggedInWorker} date={selectedDate} isOnline={isOnline} records={workerDailyAllRecords}
                        unrestricted={isStaff} refreshKey={leaveRefreshKey} onOpen={(date) => setLeaveDialog({ date })} />

                    <ProjectSelector projects={projects} selectedProjectId={selectedProjectId} disabled={isSaving} onSelect={selectProject}
                        showCopy={!!selectedProjectId && !isLoading && tasks.length > 0} isCopying={isCopyingPreviousDay} onCopy={handleCopyPreviousDay}
                        ninkuLabel={selectedProjectNinkuLabel} />
                </div>

                {isLoading && selectedProjectId && <div className="flex justify-center p-10"><Loader2 className="w-8 h-8 text-blue-500 animate-spin" /></div>}

                {!isLoading && selectedProjectId && tasks.length === 0 && (
                    <div className="text-center p-10 bg-white rounded-xl border-dashed border-2 border-slate-300">
                        <AlertCircle className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                        <p className="text-slate-500 font-bold">この現場には作業項目がありません。</p>
                    </div>
                )}

                {!isLoading && selectedProjectId && tasks.length > 0 && (
                    <div className="flex flex-col gap-4">
                        {/* 職長ダッシュボード */}
                        {isForeman && foremanSummary && (
                            <ForemanDashboard summary={foremanSummary} />
                        )}

                        {/* 職長: 承認待ちの残業申請（現場管理者の分を除く）／現場管理者 1 番目: 管理者の承認待ちの残業申請 */}
                        {isForeman && pendingApprovals.length > 0 && (
                            <PendingApprovalList kind="overtime" title="承認待ちの時間外" approvals={pendingApprovals} projects={projects}
                                approvingId={approvingId} onApprove={handleApproveOvertime} />
                        )}
                        {pendingManagerApprovals.length > 0 && (
                            <PendingApprovalList kind="overtime" title="承認待ちの時間外（現場管理者）" approvals={pendingManagerApprovals} projects={projects}
                                approvingId={approvingId} onApprove={handleApproveOvertime} />
                        )}

                        {/* 職長: 承認待ちの作業手当申請 */}
                        {isForeman && pendingAllowanceApprovals.length > 0 && (
                            <PendingApprovalList kind="allowance" title="承認待ちの作業手当" approvals={pendingAllowanceApprovals} projects={projects}
                                approvingId={approvingAllowanceId} onApprove={handleApproveWorkAllowance} />
                        )}

                        {/* ========== 会社出発時間（遠方の現場の早出。現場①のときだけ） ========== */}
                        {showDepartureField && (
                            <DepartureCard value={departureInput} onChange={changeDeparture} target={departureTarget} isTargetActual={isDepartureTargetActual}
                                isBeforeTarget={isDepartureBeforeTarget} firstStart={thisFirstStart} calc={departureCalc} />
                        )}

                        {/* ========== 作業項目カード ========== */}
                        {tasksWithCalculation.map(t => (
                            <TaskCard key={t.id} task={t} seasonConfig={seasonConfig} previousEnd={previousEndFor(t)} isForeman={isForeman}
                                isDragging={draggingTaskId === String(t.id)} isDragOver={dragOverTaskId === String(t.id)} actions={taskActions} />
                        ))}

                        {/* 新規作業項目追加 */}
                        <button onClick={handleAddNewTask}
                            className="bg-white border-2 border-dashed border-slate-300 text-slate-500 hover:text-blue-600 hover:border-blue-400 hover:bg-blue-50 py-4 rounded-xl font-bold flex items-center justify-center gap-2 transition">
                            <PlusCircle size={20} /> 新しい作業項目を追加
                        </button>

                        {/* 残業理由（残業がある場合のみ・任意） */}
                        {totalInputOvertimeHours > 0 && (
                            <OvertimeReasonCard hours={totalInputOvertimeHours} earlyHours={totalInputEarlyUnapprovedHours} reason={overtimeReason}
                                onChange={(reason) => dispatchForm({ type: 'OVERTIME_REASON_CHANGED', reason })} approver={overtimeApprover} />
                        )}

                        {/* 協力業者 (職長のみ) */}
                        {isForeman && (
                            <SubcontractorSection subcontractors={subcontractors} directory={subcontractorDirectory}
                                onAdd={addSubcontractor} onChange={updateSubcontractor} onRemove={removeSubcontractor} />
                        )}
                    </div>
                )}
            </main>

            {/* 送信フッター */}
            {selectedProjectId && tasks.length > 0 && (
                <SubmitFooter footerRef={submitFooterRef} message={saveMessage} status={submitStatus} isSaving={isSaving}
                    siteHours={totalInputHours} siteNinku={currentSiteNinku} otherHours={otherProjectsHours} dailyHours={totalDailyHours}
                    onSubmit={handleSubmit} />
            )}

            {showPasswordChange && <PasswordChangeDialog onClose={() => setShowPasswordChange(false)} />}
            {/* 「休み」画面。代理入力中は代理先の作業員の休みを開き、その人の分として入れる（§11 G3） */}
            {leaveDialog && (
                <MyLeaveDialog
                    onClose={() => {
                        setLeaveDialog(null);
                        leaveNotices.reload();
                    }}
                    worker={loggedInWorker}
                    proxy={isProxyMode}
                    unrestricted={isStaff}
                    initialDate={leaveDialog.date}
                    onChanged={() => setLeaveRefreshKey(k => k + 1)}
                />
            )}
            {/* 配置表（全画面・閲覧専用） */}
            {showAssignmentChart && (
                <WorkerAssignmentView
                    workers={assignmentWorkers}
                    projects={projects}
                    loggedInWorker={loggedInWorker}
                    onClose={() => setShowAssignmentChart(false)}
                />
            )}
        </div>
    );
};

export default WorkerApp;
