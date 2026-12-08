import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    fetchWorkersDirectoryResult,
    fetchProjectsResult,
    fetchWorkerDailyRecordsResult,
    fetchWorkerDailyBreakSettingsResult,
    fetchProjectTasksResult,
    fetchTaskRecordsResult,
    fetchSubcontractorRecordsResult,
    fetchAllProjectRecordsResult,
    fetchSubcontractorDirectoryResult,
    fetchProjectSubcontractCostResult,
    fetchLatestRecordDateBefore,
    fetchTaskRecords,
    fetchWorkerDailyRecords,
    insertProjectTask,
    insertDefaultProjectTask,
    deleteProjectDayRecords,
    saveDailyReport,
    saveWorkerDailyBreakSettings,
} from './hooks/useDailyReport';
import { Loader2, LogOut, HardHat, CheckCircle2, AlertCircle, BellRing, Save, Trash2, PlusCircle, Clock, X, Wifi, WifiOff, FileText, Download, CalendarDays, CopyPlus, GripVertical, ChevronDown, KeyRound, UserCog } from 'lucide-react';
import WorkerAssignmentView from './components/worker/WorkerAssignmentView';
import QuarterTimeSelect from './components/worker/QuarterTimeSelect';
import DayLeaveSection from './components/worker/DayLeaveSection';
import { useAuth } from './hooks/useAuth';
import LoginScreen from './components/auth/LoginScreen';
import ResetPasswordScreen from './components/auth/ResetPasswordScreen';
import { useToast } from './components/Toast';
import { useConfirm } from './components/ConfirmProvider';
import { calculateWorkHours, calculateNinku, getSeasonConfig, formatTimeDisplay, splitRecordOvertime, getStandardBreakDurations, resolveSavedBreakDurations, inferOvernight, toMinutes, isEarlyRuleActive, getDepartureTarget, getDepartureStandard, calculateDepartureHours } from './utils/workTimeUtils';
import { fetchDeparturesForWorker } from './hooks/useWorkerDepartures';
import { PROJECT_STATUS, WORKER_TYPE, SESSION_KIND } from './utils/constants';
import { isResigned } from './utils/resignation';
import { readStorage, writeStorage, removeStorage, readJson, workerStorageKey as workerKeyFor, projectStorageKey as projectKeyFor } from './utils/safeStorage';
import OwnPasswordChange from './components/tabs/settings/OwnPasswordChange';
import WorkerNoAccessScreen from './components/auth/WorkerNoAccessScreen';
import { fetchPendingApprovals, approveOvertime, fetchDayOvertimeApproval } from './lib/overtimeApprovals';
import { fetchUnacknowledgedApprovals, acknowledgeApprovals } from './lib/approvalNotices';
import { fetchPendingWorkAllowanceApprovals, approveWorkAllowance } from './lib/workAllowanceApprovals';
import { fetchWithCache, writeCache, removeCache, getDraftQueue, upsertDraft, removeDraft, clearDraftQueue, removeWorkerDrafts } from './utils/offlineCache';
import { newClientUuid, isNetworkSaveError, describeSaveError, isConflictError, buildExpectedVersions, buildProgressPayload } from './utils/dailyReportSave';
import { draftKeyOf, isSameDraftTarget, upsertIntoQueue, selectNotifiableDrafts, selectWorkerDrafts, isWorkerDraft } from './utils/draftQueueUtils';
import { fetchSystemSettings, DEFAULT_HOURLY_WAGE } from './hooks/useSystemSettings';
import { summarizeTaskCosts } from './utils/projectUtils';
import { calculateTimeOverlapWarnings } from './utils/timeOverlapUtils';
// ローカルタイムゾーンでの 'YYYY-MM-DD' 生成は dateUtils が持ち主
import { toDateStr } from './utils/dateUtils';
// 作業項目タイルの並び順の保存・適用は taskOrderUtils が持ち主
import { applyTaskOrder, saveTaskOrder } from './utils/taskOrderUtils';
import { fetchCompanyHolidays } from './hooks/useCompanyHolidays';
import { generateMultipleWorkersReportPDF } from './utils/pdfExportUtils';
import { buildWeekDays, buildWeekPrefix, fetchWorkerReportData, getBreakSettingsWarning } from './hooks/useWeeklyReportData';
import { useProjectNinku } from './hooks/useProjectNinku';
import { isSiteManagerApprover, resolveOvertimeApprover, splitApprovalsBySiteManager } from './utils/siteManagers';
import { formatNinkuRatio, NINKU_SOURCE_NOTE } from './utils/ninkuDisplay';

// 現場一覧の先頭に出す社内業務用の共通現場
const COMPANY_TASK_PROJECT_NAME = '【会社】社内業務・雑務';
// 旧来の有給用の共通現場（日報に時間を入れて有給を記録していた）。今は「この日の休み」欄で配置表に入れるため、現場一覧には出さない
const LEGACY_LEAVE_PROJECT_NAMES = ['【会社】有給', '有給', '【有給】'];

// 同じ日に別現場で記録した作業時間の合計。netWorkHours / hours は残業を含むため、残業は足さない。
const sumOtherProjectsHours = (records, projectId, date, breakDurations) => records
    .filter(r => String(r.project_id) !== String(projectId))
    .reduce((s, r) => {
        if (r.start_time && r.end_time) {
            const startTime = formatTimeDisplay(r.start_time);
            const endTime = formatTimeDisplay(r.end_time);
            return s + calculateWorkHours(startTime, endTime, date, inferOvernight(startTime, endTime), breakDurations).netWorkHours;
        }
        return s + (Number(r.hours) || 0);
    }, 0);

// 日報のオフライン用キャッシュのキー（読み込みと、保存・削除後の書き直しで同じものを使う）
const taskRecordsCacheKey = (projectId, workerId, date) => `task-records-${projectId}-${workerId}-${date}`;
const workerDailyRecordsCacheKey = (workerId, date) => `worker-daily-records-${workerId}-${date}`;
const allTaskRecordsCacheKey = (projectId) => `all-task-records-${projectId}`;

// 保存・削除が成功した後に、その日の日報キャッシュを最新の内容（空も含む）で書き直す。
// latestDailyRecords が null（取り直せなかった）なら、古い内容を残さないよう消す
const refreshDailyRecordCaches = (workerId, date, projectIds, latestDailyRecords) => {
    projectIds.forEach(projectId => {
        const key = taskRecordsCacheKey(projectId, workerId, date);
        if (latestDailyRecords) writeCache(key, latestDailyRecords.filter(r => String(r.project_id) === String(projectId)));
        else removeCache(key);
        // 職長用の現場全体の日報は件数が多いので書き直さず、古い内容だけ消す
        removeCache(allTaskRecordsCacheKey(projectId));
    });
    const dailyKey = workerDailyRecordsCacheKey(workerId, date);
    if (latestDailyRecords) writeCache(dailyKey, latestDailyRecords);
    else removeCache(dailyKey);
};

const WorkerApp = () => {
    const { showToast } = useToast();
    const { confirm, prompt } = useConfirm();
    const { isAuthenticated, isLoading: isAuthLoading, isPasswordRecovery, signOut, session, currentWorker, sessionKind } = useAuth();
    // 作業員の個人アカウントは本人に固定し、名前選択を出さない（docs/specs/worker-login.md §4.2）
    const isPersonalWorker = sessionKind === SESSION_KIND.PERSONAL_WORKER;
    // 担当者は代理入力。名前選択画面は出さず、入力画面の上の帯で入力する作業員を切り替える
    const isStaff = sessionKind === SESSION_KIND.STAFF;
    // 選んだ作業員・現場の端末保存は、ログインしている人ごとに分ける（別の人のログインに持ち越さない）
    const authUserId = session?.user?.id || '';
    const workerStorageKey = workerKeyFor(authUserId);
    const projectStorageKey = projectKeyFor(authUserId);
    const [showPasswordChange, setShowPasswordChange] = useState(false);
    const [workers, setWorkers] = useState([]);
    // 配置表（閲覧専用）用: 管理画面の配置表と同じく「配置表に表示」チェックで判定する（属性は問わない）
    const [assignmentWorkers, setAssignmentWorkers] = useState([]);
    // 名簿の全員（退職者・事務も含む）。残業の承認者の振り分け（名前で照らし合わせる）に使う
    const [workerDirectory, setWorkerDirectory] = useState([]);
    const [loggedInWorker, setLoggedInWorker] = useState(null);
    // online イベントなど、初回だけ登録するハンドラから現在の作業員名を参照するため
    const loggedInWorkerNameRef = useRef(null);
    const loggedInWorkerIdRef = useRef(null);
    useEffect(() => {
        loggedInWorkerNameRef.current = loggedInWorker?.name || null;
        loggedInWorkerIdRef.current = loggedInWorker?.id ?? null;
    }, [loggedInWorker]);
    const [isLoading, setIsLoading] = useState(true);

    const [projects, setProjects] = useState([]);
    const [selectedProjectId, setSelectedProjectId] = useState('');
    const [tasks, setTasks] = useState([]);
    const [isSaving, setIsSaving] = useState(false);
    // 送信中は作業員・現場・日付の切替や入力欄の入れ替えをさせない。送信後の処理（id の書き戻し・協力業者・一覧）が
    // 切り替え後の画面に混ざり、別の日の記録を書き換えることがあったため
    const blockWhileSaving = () => {
        if (!isSaving) return false;
        showToast('送信中です。送信が終わるまでお待ちください。', 'warning');
        return true;
    };
    const [isExportingPDF, setIsExportingPDF] = useState(false);
    const [isDownloadingPDF, setIsDownloadingPDF] = useState(false);
    const [isCopyingPreviousDay, setIsCopyingPreviousDay] = useState(false);
    const [saveMessage, setSaveMessage] = useState('');

    const [subcontractors, setSubcontractors] = useState([]);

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
    const [deletedSubcontractorIds, setDeletedSubcontractorIds] = useState([]);

    const [hourlyWage, setHourlyWage] = useState(DEFAULT_HOURLY_WAGE);
    const [allProjectRecords, setAllProjectRecords] = useState([]);
    // 下請け会社マスタ（日報の協力業者入力で選ぶ）。空のときは従来どおり会社名を手入力する
    const [subcontractorDirectory, setSubcontractorDirectory] = useState([]);
    // 職長向けの協力業者費の合計（DB が常用 + 請負を集計）。null（読み込み中・取得失敗）のときは予測粗利を「不明」にする
    const [serverSubcontractCost, setServerSubcontractCost] = useState(null);
    const [workerDailyAllRecords, setWorkerDailyAllRecords] = useState([]);
    // workerDailyAllRecords がどの作業員・日付の分か（`${workerId}|${date}`）。読み込み中・失敗時は null
    const [workerDailyRecordsKey, setWorkerDailyRecordsKey] = useState(null);
    const [dailyBreakSettings, setDailyBreakSettings] = useState(null);
    const [isLoadingBreakSettings, setIsLoadingBreakSettings] = useState(true);
    // 休憩設定を読み込めなかった（標準値で表示している）。そのまま送ると保存済みの休憩を標準値で上書きする
    const [breakSettingsLoadFailed, setBreakSettingsLoadFailed] = useState(false);
    const [isBreakSettingsExpanded, setIsBreakSettingsExpanded] = useState(false);
    // 早出の新しいルールの適用開始日（system_settings.early_rule_start_date）。null は未設定（08:00 より前はすべて承認不要）
    const [earlyRuleStartDate, setEarlyRuleStartDate] = useState(null);
    // この作業員・日付の出発時間（WorkerDailyDepartures の行）。loaded が false の間・読めなかったときは、送信で出発時間に触れない
    const [dayDeparture, setDayDeparture] = useState({ key: null, row: null, loaded: false });
    // 会社出発時間の入力欄（"HH:MM"。空は出発時間なし）
    const [departureInput, setDepartureInput] = useState('');
    // 下書きから復元した出発時間。出発時間の読み込みで上書きしないよう、読み込み後に当てる
    const restoredDepartureRef = useRef(null);
    const [draftQueue, setDraftQueue] = useState([]);
    const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
    const [isOnline, setIsOnline] = useState(navigator.onLine);
    const [isSyncingQueue, setIsSyncingQueue] = useState(false);
    // 下書き復元の世代番号。読み込み開始後に復元された場合は、その読み込み結果で入力内容を上書きしない。
    const restoreSeqRef = useRef(0);
    // 日報の行の版（id → 読み込んだときの updated_at）。送信で expected_versions として送り、
    // 画面を開いた後に管理者などが直していたら DB が競合（PT409）で止める（docs/specs/daily-report-db-hardening.md §4.5）。
    // 送信の直前にサーバーから取り直した値では比べる意味が無いので、読み込み・保存の時点の値を覚えておく。
    const recordVersionsRef = useRef(new Map());
    const rememberRecordVersions = useCallback((rows, { overwrite = true } = {}) => {
        (rows || []).forEach(r => {
            if (!r?.id || !r.updated_at) return;
            const key = String(r.id);
            if (overwrite || !recordVersionsRef.current.has(key)) recordVersionsRef.current.set(key, r.updated_at);
        });
    }, []);
    // 自動保存の世代。上げると、それまでに予約された自動保存は書き込まずに終わる（削除直後に古い入力で下書きが戻るのを防ぐ）
    const autosaveEpochRef = useRef(0);
    // 復元で現場・日付が切り替わった場合、切替後の読み込みで復元内容を上書きしないための目印。
    const pendingRestoreRef = useRef(null);

    const [selectedDate, setSelectedDate] = useState(() => toDateStr(new Date()));
    // いま表示している作業員・現場・日付。送信の await の後で、送信を始めた対象と同じかを確かめるために使う
    const currentTargetRef = useRef({ workerId: null, projectId: '', date: '' });
    useEffect(() => {
        currentTargetRef.current = { workerId: loggedInWorker?.id ?? null, projectId: String(selectedProjectId), date: selectedDate };
    }, [loggedInWorker, selectedProjectId, selectedDate]);

    // 配置表（全画面・閲覧専用）の表示状態
    const [showAssignmentChart, setShowAssignmentChart] = useState(false);

    // 残業理由（その現場・その日の残業に対する任意のメモ）
    const [overtimeReason, setOvertimeReason] = useState('');
    // 表示中の現場・日付の残業申請の状態（送信で承認済みの残業が承認待ちに戻ったかの判定用）。
    // 切替直後や送信後の取り直しで別の現場・日付の状態と取り違えないよう、projectId / date を一緒に持つ
    const [dayOvertimeApproval, setDayOvertimeApproval] = useState(null);
    // 本人がまだ確認していない「承認されました」のお知らせ
    const [approvalNotices, setApprovalNotices] = useState([]);
    const [isAcknowledging, setIsAcknowledging] = useState(false);
    // 職長: 承認待ちの残業申請リスト
    const [pendingApprovals, setPendingApprovals] = useState([]);
    // 現場管理者 1 番目の人が承認する、管理者の残業申請
    const [pendingManagerApprovals, setPendingManagerApprovals] = useState([]);
    const [approvingId, setApprovingId] = useState(null);
    // 職長: 承認待ちの作業手当申請リスト
    const [pendingAllowanceApprovals, setPendingAllowanceApprovals] = useState([]);
    const [approvingAllowanceId, setApprovingAllowanceId] = useState(null);

    // Initial load
    // 認証が確定してログイン済みになるまでデータ取得を待つ。
    // （未認証のまま実行すると RLS で空の結果が返り、さらに fetchWithCache が
    //   その空データをキャッシュしてしまい、ログイン直後だけでなく再読込後も空になる）
    useEffect(() => {
        if (isAuthLoading || !isAuthenticated) return;
        const init = async () => {
            setIsLoading(true);
            try {
                setDraftQueue(getDraftQueue());

                const savedProjectId = readStorage(projectStorageKey);
                if (savedProjectId) setSelectedProjectId(savedProjectId);

                const { data: wData } = await fetchWithCache('workers', fetchWorkersDirectoryResult);
                // 退職の判定は DB と同じく「退職日が今日以前」（退職予定日の前日までは在籍）
                const selectableWorkers = wData
                    // 下請け会社の配置行（subcontractor_id あり）は、日報を入力する人ではないので選べないようにする
                    ? wData.filter(w => w.name && w.name.trim() !== '' && !isResigned(w.resignation_date) && w.worker_type !== WORKER_TYPE.OFFICE && !w.subcontractor_id)
                    : null;
                if (selectableWorkers) setWorkers(selectableWorkers);
                if (wData) setWorkerDirectory(wData);
                if (wData) setAssignmentWorkers(wData.filter(w => w.name && w.name.trim() !== '' && !isResigned(w.resignation_date) && w.show_in_assignment !== false));
                // 管理者が名前を直していることがあるので、名簿の最新の内容に差し替える。
                // 古い名前のままだと日報が旧名で保存され、職長の判定（名前と ID の照合）にも通らない
                const fresh = (worker) => wData?.find(w => String(w.id) === String(worker?.id)) || worker;

                if (isPersonalWorker) {
                    // 作業員の個人アカウントは本人に固定（?workerId= は無視する）
                    setLoggedInWorker(fresh(currentWorker));
                } else if (isStaff) {
                    // 担当者（代理入力）は名前選択画面を出さず、次の順で入力する作業員を決める:
                    // 管理画面の「日報編集」リンクの ?workerId=<id> → この端末で前回選んだ作業員 → 担当者兼作業員なら本人 → 名簿の先頭
                    const workerIdParam = new URLSearchParams(window.location.search).get('workerId');
                    const targetWorker = workerIdParam && wData
                        ? wData.find(w => String(w.id) === workerIdParam)
                        : null;
                    const savedWorker = readJson(workerStorageKey);
                    // 前回の作業員が退職・削除されていたら使わない
                    const savedInList = savedWorker && selectableWorkers?.find(w => String(w.id) === String(savedWorker.id));
                    const chosen = targetWorker || savedInList
                        || (currentWorker ? fresh(currentWorker) : null)
                        || selectableWorkers?.[0] || null;
                    if (chosen) {
                        setLoggedInWorker(chosen);
                        writeStorage(workerStorageKey, JSON.stringify(chosen));
                    }
                }

                // 現場一覧は金額の列を含まない名簿ビューから読む。以前のキャッシュ（キー 'projects'）は
                // 金額の列を含むので、端末から消す（docs/specs/daily-report-db-hardening.md §4.8）
                removeCache('projects');
                const { data: pData } = await fetchWithCache('projects-directory', fetchProjectsResult);
                if (pData) setProjects(pData);

                // system_settings へのアクセスは useSystemSettings.js に集約している。
                // fetchWithCache は {data, error} 形式を期待するため、throw を error に戻して渡す。
                const { data: settingsData } = await fetchWithCache('hourly_wage',
                    () => fetchSystemSettings('hourly_wage')
                        .then(data => ({ data, error: null }))
                        .catch(error => ({ data: null, error }))
                );
                if (settingsData && settingsData.hourly_wage) setHourlyWage(settingsData.hourly_wage);

                // 早出の適用開始日。列が無い古い DB で時給の読み込みを巻き込まないよう、別に読む
                const { data: earlyRuleData } = await fetchWithCache('early-rule-start-date',
                    () => fetchSystemSettings('early_rule_start_date')
                        .then(data => ({ data, error: null }))
                        .catch(error => ({ data: null, error }))
                );
                setEarlyRuleStartDate(earlyRuleData?.early_rule_start_date || null);
            } catch (error) {
                console.error('Initialization error:', error);
            } finally {
                setIsLoading(false);
            }
        };
        init();

        const handleOnline = () => {
            setIsOnline(true);
            // 他の作業員の下書きは数えない（共有端末で他人の下書きを知らせない）
            const queued = selectWorkerDrafts(getDraftQueue(), loggedInWorkerNameRef.current, loggedInWorkerIdRef.current);
            if (queued.length > 0) {
                showToast(`通信が回復しました。未送信のデータが${queued.length}件あります。内容を確認して送信してください。`, 'warning');
            }
        };
        const handleOffline = () => setIsOnline(false);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    // sessionKind・本人が決まってから作業員を決める（担当者・作業員の情報の取得は isAuthLoading に含まれる）
    }, [isAuthLoading, isAuthenticated, sessionKind, currentWorker?.id, authUserId]);

    // Fetch worker daily records across ALL projects
    // 作業員・日付を切り替えたら前の分を消し、遅れて届いた前の作業員・日付の応答は捨てる
    // （残すと別の人・別の日の入力済みチップや重複警告が出て、チップの × で今の作業員の記録を消せてしまう）
    useEffect(() => {
        setWorkerDailyAllRecords([]);
        setWorkerDailyRecordsKey(null);
        if (!loggedInWorker || !selectedDate) return undefined;
        let active = true;
        const fetch = async () => {
            try {
                const { data } = await fetchWithCache(workerDailyRecordsCacheKey(loggedInWorker.id, selectedDate),
                    () => fetchWorkerDailyRecordsResult(loggedInWorker.name, selectedDate)
                );
                if (!active) return;
                setWorkerDailyAllRecords(data || []);
                setWorkerDailyRecordsKey(`${loggedInWorker.id}|${selectedDate}`);
                // 休憩の再計算で書き換える他の現場の行の版（この現場の行は、現場の読み込みで覚えた値を優先する）
                rememberRecordVersions(data, { overwrite: false });
            } catch (e) {
                console.error(e);
                if (active) showToast('この日の他の現場の入力を読み込めませんでした。本日合計と時間の重複の確認に含まれていません。', 'warning');
            }
        };
        fetch();
        return () => { active = false; };
    }, [loggedInWorker, selectedDate]);

    // 休憩設定は現場をまたいで共有するため、作業員・日付単位で取得する。
    useEffect(() => {
        let active = true;
        setIsBreakSettingsExpanded(false);
        if (!loggedInWorker || !selectedDate) {
            setDailyBreakSettings(null);
            setIsLoadingBreakSettings(false);
            return () => { active = false; };
        }
        // 下書き復元で日付が切り替わった直後は、復元した休憩設定を保持する
        const pending = pendingRestoreRef.current;
        if (pending && !pending.breakApplied && pending.date === selectedDate) {
            pending.breakApplied = true;
            if (pending.loadApplied) pendingRestoreRef.current = null;
            setIsLoadingBreakSettings(false);
            return () => { active = false; };
        }
        setIsLoadingBreakSettings(true);
        setBreakSettingsLoadFailed(false);
        setDailyBreakSettings(null);
        const startSeq = restoreSeqRef.current;
        fetchWithCache(`worker-break-settings-${loggedInWorker.id}-${selectedDate}`,
            () => fetchWorkerDailyBreakSettingsResult(loggedInWorker.name, selectedDate)
        ).then(({ data }) => {
            if (!active) return;
            if (restoreSeqRef.current !== startSeq) return;
            const saved = resolveSavedBreakDurations(data?.break_durations, selectedDate);
            setDailyBreakSettings({ workerName: loggedInWorker.name, date: selectedDate, durations: saved });
        }).catch(error => {
            console.error('Daily break settings load error:', error);
            if (active) {
                setBreakSettingsLoadFailed(true);
                setDailyBreakSettings({ workerName: loggedInWorker.name, date: selectedDate, durations: getStandardBreakDurations(selectedDate) });
                showToast('休憩設定を読み込めませんでした。通信状態を確認してください。', 'error');
            }
        }).finally(() => { if (active) setIsLoadingBreakSettings(false); });
        return () => { active = false; };
    }, [loggedInWorker, selectedDate]);

    // 会社出発時間（遠方の現場の早出）は作業員・日付単位。休憩設定と同じく、日付を切り替えたら読み直す
    useEffect(() => {
        if (!loggedInWorker || !selectedDate) {
            setDayDeparture({ key: null, row: null, loaded: false });
            return undefined;
        }
        const key = `${loggedInWorker.id}|${selectedDate}`;
        let active = true;
        setDayDeparture({ key, row: null, loaded: false });
        fetchWithCache(`worker-departure-${loggedInWorker.id}-${selectedDate}`,
            () => fetchDeparturesForWorker(loggedInWorker.name, selectedDate, selectedDate)
                .then(rows => ({ data: rows[0] ?? null, error: null }))
                .catch(error => ({ data: null, error }))
        ).then(({ data, error }) => {
            if (!active) return;
            if (error) throw error;
            setDayDeparture({ key, row: data ?? null, loaded: true });
        }).catch(error => {
            console.error('Departure load error:', error);
            if (active) {
                setDayDeparture({ key, row: null, loaded: false });
                showToast('会社出発時間を読み込めませんでした。通信状態を確認してから、日付を選び直してください。', 'error');
            }
        });
        return () => { active = false; };
    }, [loggedInWorker, selectedDate]);

    // 入力欄は、読み込んだ出発時間がこの現場（現場①）のものなら、その時刻にする
    useEffect(() => {
        const restored = restoredDepartureRef.current;
        if (restored && restored.date === selectedDate && String(restored.projectId) === String(selectedProjectId)) {
            // 復元先の作業員・日付の出発時間を読み終えてから入れる（切り替え直後は前の日付の状態が残っている）
            if (!dayDeparture.loaded || dayDeparture.key !== `${loggedInWorker?.id}|${restored.date}`) return;
            restoredDepartureRef.current = null;
            setDepartureInput(restored.value || '');
            return;
        }
        const row = dayDeparture.row;
        setDepartureInput(row && String(row.project_id) === String(selectedProjectId)
            ? formatTimeDisplay(row.departure_time)
            : '');
    }, [dayDeparture, selectedProjectId, selectedDate, loggedInWorker]);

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

    // Load tasks when project is selected
    useEffect(() => {
        if (!selectedProjectId || !loggedInWorker) { setTasks([]); return; }

        // 切替後に古い応答が届いても反映しないためのフラグ
        let active = true;
        const startSeq = restoreSeqRef.current;
        // 下書き復元で現場・日付が切り替わった直後の読み込みでは、復元した入力内容を上書きしない
        let keepRestoredInputs = false;
        let keepRestoredReason = false;
        const pending = pendingRestoreRef.current;
        if (pending && !pending.loadApplied && pending.projectId === String(selectedProjectId) && pending.date === selectedDate) {
            pending.loadApplied = true;
            if (pending.breakApplied) pendingRestoreRef.current = null;
            keepRestoredInputs = true;
            keepRestoredReason = pending.hasReason === true;
        }

        // 前の現場・日付の入力欄を残さない。読み込みに失敗したとき前の入力（record_id 付き）が残ると、
        // 別の日・別の現場の日報として送られ、その行が書き換わってしまう
        if (!keepRestoredInputs) {
            setTasks([]);
            setSubcontractors([]);
        }
        // 作業項目・自分の記録を読み終えたか（読み込みの失敗を知らせる文言を分けるため）
        let reportLoaded = false;

        const loadProjectDetails = async () => {
            setIsLoading(true);
            setSaveMessage('');
            try {
                const targetDate = selectedDate;
                const tasksCacheKey = `project-tasks-${selectedProjectId}`;
                let { data: tData, fromCache: tFromCache } = await fetchWithCache(tasksCacheKey,
                    () => fetchProjectTasksResult(selectedProjectId)
                );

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
                        workerId: loggedInWorker.id,
                        workerName: loggedInWorker.name,
                    });
                    if (insertedData) {
                        tData = insertedData;
                    }
                }

                if (!active) return;

                const { data: rData, fromCache: rFromCache } = await fetchWithCache(taskRecordsCacheKey(selectedProjectId, loggedInWorker.id, targetDate),
                    () => fetchTaskRecordsResult(selectedProjectId, loggedInWorker.name, targetDate)
                );
                const { data: sData } = await fetchWithCache(`subcontractor-records-${selectedProjectId}-${targetDate}`,
                    () => fetchSubcontractorRecordsResult(selectedProjectId, targetDate)
                );

                // 読み込んだ行の版を覚える（キャッシュから読んだ行は古い版になり、送信で競合として止まる）
                if (active) rememberRecordVersions(rData);

                const mappedTasks = (tData || []).map(t => {
                    // 複数レコード対応: filter で全レコード取得
                    const todayRecords = (rData || []).filter(r => r.project_task_id === t.id);
                    const time_slots = todayRecords.length > 0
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
                                saved_early_overtime_hours: splitRecordOvertime(r).early,
                            } : {}),
                            // 端末のキャッシュから読んだ行（電波が無いとき）。サーバーではもう消されているかもしれない
                            ...(rFromCache ? { from_cache: true } : {}),
                        }))
                        : [{ slot_id: `new-${Date.now()}-${t.id}`, record_id: null, start_time: '', end_time: '', is_overnight: false }];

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

                if (!active) return;
                // 読み込み中に下書きが復元された場合も、復元内容を優先する
                if (!keepRestoredInputs && restoreSeqRef.current === startSeq) {
                    setTasks(applyTaskOrder(mappedTasks, selectedProjectId));
                    setSubcontractors(sData || []);
                    setDeletedSubcontractorIds([]);
                    setHasUnsavedChanges(false);
                }
                reportLoaded = true;

                // 既存の残業申請（理由と承認状態）を読み込む（その現場・その日・この作業員）
                // 下書きを復元した直後は、下書きの理由を優先する
                try {
                    const approval = await fetchDayOvertimeApproval(selectedProjectId, loggedInWorker.name, selectedDate);
                    if (active) setDayOvertimeApproval({ ...approval, projectId: String(selectedProjectId), date: selectedDate });
                    if (!keepRestoredReason && active && restoreSeqRef.current === startSeq) setOvertimeReason(approval.reason);
                } catch (e) {
                    if (active) setDayOvertimeApproval(null);
                    if (!keepRestoredReason && active && restoreSeqRef.current === startSeq) setOvertimeReason('');
                }
                if (!active) return;

                if (project && project.foreman_worker_id === loggedInWorker.id) {
                    const { data: allRecords } = await fetchWithCache(`all-task-records-${selectedProjectId}`,
                        () => fetchAllProjectRecordsResult(selectedProjectId)
                    );
                    if (!active) return;
                    setAllProjectRecords(allRecords || []);
                    const { data: costData, error: costError } = await fetchProjectSubcontractCostResult(selectedProjectId, loggedInWorker.id, loggedInWorker.name);
                    if (!active) return;
                    setServerSubcontractCost(costError || costData == null ? null : Number(costData));
                } else {
                    setAllProjectRecords([]);
                    setServerSubcontractCost(null);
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
    }, [selectedProjectId, loggedInWorker, selectedDate]);

    // 下請け会社マスタを読み込む（ログイン後に1回。ビューが無い・空のときは手入力のまま）
    useEffect(() => {
        if (!loggedInWorker) return undefined;
        let active = true;
        (async () => {
            const { data, error } = await fetchWithCache('subcontractor-directory', () => fetchSubcontractorDirectoryResult());
            if (active && !error) setSubcontractorDirectory(data || []);
        })();
        return () => { active = false; };
    }, [loggedInWorker]);

    // 本人の「承認されました」のお知らせを読み込む（共有アカウントのため、選んだ作業員の分だけ）
    const loadApprovalNotices = useCallback(async () => {
        if (!loggedInWorker?.name) { setApprovalNotices([]); return; }
        try {
            const notices = await fetchUnacknowledgedApprovals(loggedInWorker.name);
            // 読み込み中に作業員が切り替わっていたら反映しない
            if (loggedInWorkerNameRef.current === loggedInWorker.name) setApprovalNotices(notices);
        } catch (e) {
            // お知らせは補助的な表示なので、読めなくても日報の入力は止めない（知らせるだけ）
            console.error('Failed to load approval notices:', e);
            showToast('承認のお知らせを読み込めませんでした。電波の良いところで画面を読み込み直してください。', 'warning');
        }
    }, [loggedInWorker]);

    useEffect(() => { loadApprovalNotices(); }, [loadApprovalNotices]);

    // お知らせを確認済みにする（表示中のものをまとめて）
    const handleAcknowledgeNotices = async () => {
        if (!loggedInWorker || approvalNotices.length === 0) return;
        setIsAcknowledging(true);
        try {
            await acknowledgeApprovals({
                workerName: loggedInWorker.name,
                workerId: loggedInWorker.id,
                notices: approvalNotices,
            });
            setApprovalNotices([]);
        } catch (e) {
            console.error('Acknowledge approvals error:', e);
            showToast(describeSaveError(e, { action: '確認', fallback: 'お知らせの確認を記録できませんでした。' }), 'error');
        } finally {
            setIsAcknowledging(false);
        }
    };

    // 職長が担当する全現場の承認待ち残業を読み込む（現場管理者の申請は管理者 1 番目が承認するので除く）
    const loadForemanPendingApprovals = useCallback(async () => {
        if (!loggedInWorker) { setPendingApprovals([]); return; }
        const foremanProjectIds = projects
            .filter(p => p.foreman_worker_id === loggedInWorker.id)
            .map(p => p.id);
        if (foremanProjectIds.length === 0) { setPendingApprovals([]); return; }
        try {
            const data = await fetchPendingApprovals(foremanProjectIds);
            setPendingApprovals(splitApprovalsBySiteManager(data, projects, workerDirectory).otherApps);
        } catch (e) {
            console.error('Failed to load pending approvals:', e);
        }
    }, [loggedInWorker, projects, workerDirectory]);

    // 現場管理者 1 番目の人が承認する、全現場の管理者の承認待ち残業を読み込む
    const loadManagerPendingApprovals = useCallback(async () => {
        if (!loggedInWorker) { setPendingManagerApprovals([]); return; }
        const approverProjectIds = projects
            .filter(p => isSiteManagerApprover(p, loggedInWorker.id))
            .map(p => p.id);
        if (approverProjectIds.length === 0) { setPendingManagerApprovals([]); return; }
        try {
            const data = await fetchPendingApprovals(approverProjectIds);
            setPendingManagerApprovals(splitApprovalsBySiteManager(data, projects, workerDirectory).managerApps);
        } catch (e) {
            console.error('Failed to load pending site manager approvals:', e);
        }
    }, [loggedInWorker, projects, workerDirectory]);

    const loadPendingApprovals = useCallback(
        () => Promise.all([loadForemanPendingApprovals(), loadManagerPendingApprovals()]),
        [loadForemanPendingApprovals, loadManagerPendingApprovals],
    );

    useEffect(() => { loadPendingApprovals(); }, [loadPendingApprovals]);

    // 残業申請を承認する
    const handleApproveOvertime = async (id) => {
        setApprovingId(id);
        try {
            // 一覧で見た時間・更新日時を渡し、その後に作業員が直していたら承認しない
            const seen = pendingApprovals.find(a => a.id === id) || pendingManagerApprovals.find(a => a.id === id);
            await approveOvertime(id, loggedInWorker.name, loggedInWorker.id, seen);
            await loadPendingApprovals();
            loadApprovalNotices();
            showToast('残業を承認しました。', 'success');
        } catch (e) {
            console.error('Approve overtime error:', e);
            showToast(describeSaveError(e, { action: '承認', fallback: '承認に失敗しました。' }), 'error');
            // 他の端末で承認・取り消し済みのこともあるので一覧を取り直す
            loadPendingApprovals();
        } finally {
            setApprovingId(null);
        }
    };

    // 職長が担当する全現場の承認待ち作業手当を読み込む
    const loadPendingAllowanceApprovals = useCallback(async () => {
        if (!loggedInWorker) { setPendingAllowanceApprovals([]); return; }
        const foremanProjectIds = projects
            .filter(p => p.foreman_worker_id === loggedInWorker.id)
            .map(p => p.id);
        if (foremanProjectIds.length === 0) { setPendingAllowanceApprovals([]); return; }
        try {
            const data = await fetchPendingWorkAllowanceApprovals(foremanProjectIds);
            setPendingAllowanceApprovals(data);
        } catch (e) {
            console.error('Failed to load pending work allowance approvals:', e);
        }
    }, [loggedInWorker, projects]);

    useEffect(() => { loadPendingAllowanceApprovals(); }, [loadPendingAllowanceApprovals]);

    // 作業手当申請を承認する
    const handleApproveWorkAllowance = async (id) => {
        setApprovingAllowanceId(id);
        try {
            // 一覧で見た作業・更新日時を渡し、その後に作業員が直していたら承認しない
            await approveWorkAllowance(id, loggedInWorker.name, loggedInWorker.id, pendingAllowanceApprovals.find(a => a.id === id));
            await loadPendingAllowanceApprovals();
            loadApprovalNotices();
            showToast('作業手当を承認しました。', 'success');
        } catch (e) {
            console.error('Approve work allowance error:', e);
            showToast(describeSaveError(e, { action: '承認', fallback: '承認に失敗しました。' }), 'error');
            loadPendingAllowanceApprovals();
        } finally {
            setApprovingAllowanceId(null);
        }
    };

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
        autosaveEpochRef.current += 1;
        // 破棄を選んだので、いまの作業員・現場・日付の自動保存も消す
        if (hasUnsavedChanges) discardCurrentAutosave();
        setHasUnsavedChanges(false);
        setTasks([]); setSubcontractors([]); setDeletedSubcontractorIds([]);
        setLoggedInWorker(next);
        writeStorage(workerStorageKey, JSON.stringify(next));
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
        if (loggedInWorker) setDraftQueue(removeWorkerDrafts(loggedInWorker.name, loggedInWorker.id).queue);
        setHasUnsavedChanges(false);
        removeStorage(projectStorageKey);
        setLoggedInWorker(null);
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
        clearDraftQueue();
        setDraftQueue([]);
        setLoggedInWorker(null);
        await signOut();
    };

    const handleLogout = () => (isPersonalWorker ? handlePersonalLogout() : handleStaffLogout());

    // 日報出力の休憩設定を読めるか（RLS: 担当者は全員、作業員の個人アカウントは本人だけ）
    const canReadReportBreakSettings = isStaff
        || (isPersonalWorker && String(loggedInWorker?.id ?? '') === String(currentWorker?.id ?? ''));

    // 日報PDF出力（選択中の日付を含む月〜日の週で出力）
    const handleExportReportPDF = async () => {
        if (!loggedInWorker) return;
        setIsExportingPDF(true);
        try {
            const days = buildWeekDays(selectedDate, { alignToMonday: true });
            const weekPrefix = buildWeekPrefix(days[0]);

            const holidayData = await fetchCompanyHolidays();

            const workerData = await fetchWorkerReportData({
                workerName: loggedInWorker.name,
                days,
                projects,
                foremanWorkerId: loggedInWorker.id,
                canReadBreakSettings: canReadReportBreakSettings,
            });

            generateMultipleWorkersReportPDF([workerData], weekPrefix, holidayData || [], false);
            showToast('日報プレビューを表示しました', 'success');
            const breakWarning = getBreakSettingsWarning([workerData]);
            if (breakWarning) showToast(breakWarning, 'warning');
        } catch (e) {
            console.error(e);
            showToast(e?.message || 'PDF出力中にエラーが発生しました。', 'error');
        } finally {
            setIsExportingPDF(false);
        }
    };

    // 日報PDF保存（印刷画面を通さずにPDFファイルをダウンロード。週の決め方は日報出力と同じ）
    const handleDownloadReportPDF = async () => {
        if (!loggedInWorker) return;
        setIsDownloadingPDF(true);
        try {
            const days = buildWeekDays(selectedDate, { alignToMonday: true });
            const weekPrefix = buildWeekPrefix(days[0]);
            const [holidayData, workerData, { downloadWorkerReportPDF }] = await Promise.all([
                fetchCompanyHolidays(),
                fetchWorkerReportData({
                    workerName: loggedInWorker.name,
                    days,
                    projects,
                    foremanWorkerId: loggedInWorker.id,
                    canReadBreakSettings: canReadReportBreakSettings,
                }),
                // PDF 生成ライブラリは大きいので、使うときに読み込む
                import('./WorkerReportPDF'),
            ]);
            const result = await downloadWorkerReportPDF([workerData], weekPrefix, holidayData || [], {
                confirmShare: () => confirm({
                    title: '日報PDFができました',
                    message: '共有メニューを開きます。「"ファイル"に保存」を選ぶと保存できます。',
                    confirmText: '共有メニューを開く',
                    variant: 'primary',
                }),
            });
            // 管理者画面の PDF 保存と同じ流れ: 取りやめたら何も出さず、保存・共有したら休憩設定の警告を添える
            if (result === 'cancelled') return;
            if (result === 'downloaded') showToast('日報PDFを保存しました', 'success');
            const breakWarning = getBreakSettingsWarning([workerData]);
            if (breakWarning) showToast(breakWarning, 'warning');
        } catch (e) {
            console.error(e);
            showToast(e?.message || 'PDF保存中にエラーが発生しました。', 'error');
        } finally {
            setIsDownloadingPDF(false);
        }
    };

    // ========== タスク操作 ==========
    const updateTaskField = (taskId, field, value) => {
        setHasUnsavedChanges(true);
        setTasks(prev => prev.map(t => t.id === taskId ? { ...t, [field]: value } : t));
    };

    // 作業項目タイルの並び替え（作業名を長押し＋ドラッグ）
    // fromId のタイルを toId のタイルの位置へ移動する。並び順は作業員・現場ごとに localStorage へ保存。
    const reorderTasks = useCallback((fromId, toId) => {
        if (fromId == null || toId == null || String(fromId) === String(toId)) return;
        setTasks(prev => {
            const fromIndex = prev.findIndex(t => String(t.id) === String(fromId));
            const toIndex = prev.findIndex(t => String(t.id) === String(toId));
            if (fromIndex === -1 || toIndex === -1) return prev;
            const next = [...prev];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            saveTaskOrder(next, selectedProjectId);
            return next;
        });
    }, [selectedProjectId]);

    // ドラッグ状態（作業項目タイルの長押し並び替え用）
    const [draggingTaskId, setDraggingTaskId] = useState(null);
    const [dragOverTaskId, setDragOverTaskId] = useState(null);
    // window に着脱するリスナーやタイマーを保持する。関数の同一性を固定するため ref に集約する。
    const dragRef = useRef({
        active: false,
        fromId: null,
        longPressTimer: null,
        startX: 0,
        startY: 0,
        overId: null,
        onMove: null,
        onUp: null,
        // 端部オートスクロール用
        pointerX: 0,        // 直近のポインタ座標（clientX / clientY）
        pointerY: 0,
        scrollRaf: null,    // requestAnimationFrame のハンドル
        scrollSpeed: 0,     // 現在のスクロール速度（px/frame）。正=下方向、負=上方向
    });

    // ドラッグ中、ポインタが画面の上端／下端に近いほど速く自動スクロールする。
    const EDGE_SCROLL_ZONE = 90;      // 端からこの範囲(px)に入るとスクロール開始
    const EDGE_SCROLL_MAX_SPEED = 18; // 端に密着したときの最大速度(px/frame)

    const stopEdgeScroll = useCallback(() => {
        const st = dragRef.current;
        if (st.scrollRaf != null) {
            cancelAnimationFrame(st.scrollRaf);
            st.scrollRaf = null;
        }
        st.scrollSpeed = 0;
    }, []);

    // 現在のポインタ Y 座標から上端／下端への接近度合いを求め、必要ならスクロールループを回す。
    const updateEdgeScroll = useCallback(() => {
        const st = dragRef.current;
        const vh = window.innerHeight;
        const y = st.pointerY;
        let speed = 0;
        if (y < EDGE_SCROLL_ZONE) {
            // 端に近いほど ratio が 1 に近づく → 速く上スクロール
            const ratio = (EDGE_SCROLL_ZONE - y) / EDGE_SCROLL_ZONE;
            speed = -Math.ceil(ratio * EDGE_SCROLL_MAX_SPEED);
        } else if (y > vh - EDGE_SCROLL_ZONE) {
            const ratio = (y - (vh - EDGE_SCROLL_ZONE)) / EDGE_SCROLL_ZONE;
            speed = Math.ceil(ratio * EDGE_SCROLL_MAX_SPEED);
        }
        st.scrollSpeed = speed;

        if (speed !== 0 && st.scrollRaf == null) {
            const step = () => {
                const s = dragRef.current;
                if (!s.active || s.scrollSpeed === 0) {
                    s.scrollRaf = null;
                    return;
                }
                const before = window.scrollY;
                window.scrollBy(0, s.scrollSpeed);
                // これ以上スクロールできない（先頭／末尾に到達）なら停止
                if (window.scrollY === before) {
                    s.scrollRaf = null;
                    s.scrollSpeed = 0;
                    return;
                }
                // スクロールで下敷きのタイルが変わるのでドロップ先を再判定
                const overId = findTaskIdAtPoint(s.pointerX, s.pointerY);
                const nextOver = overId && overId !== String(s.fromId) ? overId : null;
                if (nextOver !== s.overId) {
                    s.overId = nextOver;
                    setDragOverTaskId(nextOver);
                }
                s.scrollRaf = requestAnimationFrame(step);
            };
            st.scrollRaf = requestAnimationFrame(step);
        }
    }, []);

    // 最新の reorderTasks を ref 経由で参照できるようにする（リスナー内から呼ぶため）
    const reorderTasksRef = useRef(reorderTasks);
    useEffect(() => { reorderTasksRef.current = reorderTasks; }, [reorderTasks]);

    const teardownDragListeners = useCallback(() => {
        const st = dragRef.current;
        if (st.longPressTimer) { clearTimeout(st.longPressTimer); st.longPressTimer = null; }
        if (st.onMove) { window.removeEventListener('pointermove', st.onMove); st.onMove = null; }
        if (st.onUp) {
            window.removeEventListener('pointerup', st.onUp);
            window.removeEventListener('pointercancel', st.onUp);
            st.onUp = null;
        }
        stopEdgeScroll();
    }, [stopEdgeScroll]);

    // タイル要素からタスクidを引く（ポインタ座標のヒットテスト用）
    const findTaskIdAtPoint = (clientX, clientY) => {
        const el = document.elementFromPoint(clientX, clientY);
        if (!el) return null;
        const tile = el.closest('[data-task-tile-id]');
        return tile ? tile.getAttribute('data-task-tile-id') : null;
    };

    // アンマウント時にリスナーを確実に外す
    useEffect(() => teardownDragListeners, [teardownDragListeners]);

    const handleTaskHandlePointerDown = (e, taskId) => {
        // 主ボタン（タッチ / 左クリック）のみ
        if (e.button != null && e.button !== 0) return;
        teardownDragListeners();
        const st = dragRef.current;
        st.active = false;
        st.fromId = taskId;
        st.startX = e.clientX;
        st.startY = e.clientY;
        st.pointerX = e.clientX;
        st.pointerY = e.clientY;
        st.overId = null;

        const onMove = (ev) => {
            const s = dragRef.current;
            if (!s.active) {
                // 長押し確定前に大きく動いたらスクロール意図とみなしてキャンセル
                if (Math.abs(ev.clientX - s.startX) > 10 || Math.abs(ev.clientY - s.startY) > 10) {
                    teardownDragListeners();
                }
                return;
            }
            ev.preventDefault();
            s.pointerX = ev.clientX;
            s.pointerY = ev.clientY;
            const overId = findTaskIdAtPoint(ev.clientX, ev.clientY);
            const next = overId && overId !== String(s.fromId) ? overId : null;
            if (next !== s.overId) {
                s.overId = next;
                setDragOverTaskId(next);
            }
            // 上端／下端に近ければ自動スクロール（接近度合いで速度を段階変化）
            updateEdgeScroll();
        };
        const onUp = () => {
            const s = dragRef.current;
            const wasActive = s.active;
            const fromId = s.fromId;
            const overId = s.overId;
            teardownDragListeners();
            s.active = false;
            s.fromId = null;
            s.overId = null;
            setDraggingTaskId(null);
            setDragOverTaskId(null);
            if (wasActive && fromId != null && overId != null) {
                reorderTasksRef.current(fromId, overId);
            }
        };

        st.onMove = onMove;
        st.onUp = onUp;
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);

        // 250ms 長押しでドラッグ開始
        st.longPressTimer = setTimeout(() => {
            const s = dragRef.current;
            s.longPressTimer = null;
            s.active = true;
            setDraggingTaskId(String(taskId));
            if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* noop */ } }
        }, 250);
    };

    const updateSlotField = (taskId, slotId, field, value) => {
        setHasUnsavedChanges(true);
        setTasks(prev => prev.map(t => {
            if (t.id !== taskId) return t;
            return {
                ...t, time_slots: t.time_slots.map(s => {
                    if (s.slot_id !== slotId) return s;
                    const next = { ...s, [field]: value };
                    // 時刻を変えたら翌日フラグを読み込み時と同じ規則で付け直す（チェックボックスで上書き可）
                    if (field === 'start_time' || field === 'end_time') {
                        next.is_overnight = inferOvernight(next.start_time, next.end_time);
                    }
                    return next;
                })
            };
        }));
    };

    const addTimeSlot = (taskId) => {
        setHasUnsavedChanges(true);
        setTasks(prev => prev.map(t => {
            if (t.id !== taskId) return t;
            return { ...t, time_slots: [...t.time_slots, { slot_id: `new-${Date.now()}`, record_id: null, start_time: '', end_time: '', is_overnight: false }] };
        }));
    };

    const removeTimeSlot = (taskId, slotId, recordId) => {
        setHasUnsavedChanges(true);
        setTasks(prev => prev.map(t => {
            if (t.id !== taskId) return t;
            const newSlots = t.time_slots.filter(s => s.slot_id !== slotId);
            const newDeleted = recordId ? [...t.deleted_record_ids, recordId] : t.deleted_record_ids;
            return {
                ...t,
                time_slots: newSlots.length > 0 ? newSlots : [{ slot_id: `new-${Date.now()}`, record_id: null, start_time: '', end_time: '', is_overnight: false }],
                deleted_record_ids: newDeleted,
            };
        }));
    };

    // 直前に入力実績がある日のこの現場のデータを、現在の日付にコピーする
    const handleCopyPreviousDay = async () => {
        if (blockWhileSaving()) return;
        if (!selectedProjectId || !loggedInWorker) {
            showToast('先に現場を選択してください。', 'error');
            return;
        }
        setIsCopyingPreviousDay(true);
        try {
            // 現在の日付より前で、この作業員・この現場に実績がある最新の日付を1件取得
            const sourceDate = await fetchLatestRecordDateBefore(selectedProjectId, loggedInWorker.name, selectedDate);
            if (!sourceDate) {
                showToast('この現場で、これより前の入力データが見つかりませんでした。', 'warning');
                return;
            }

            // その日のこの作業員・この現場の全レコードを取得
            const srcRecords = await fetchTaskRecords(selectedProjectId, loggedInWorker.name, sourceDate);
            if (srcRecords.length === 0) {
                showToast('コピー元のデータが見つかりませんでした。', 'warning');
                return;
            }

            const ok = await confirm({
                title: '前日の作業をコピー',
                message: `${sourceDate} の入力内容を現在の入力欄にコピーします。${hasUnsavedChanges ? '未送信の入力内容は上書きされます。' : ''}コピー元にある作業項目は、この日の送信済みの時間も送信時に置き換わります。よろしいですか？`,
                confirmText: 'コピーする',
                variant: hasUnsavedChanges ? 'danger' : 'primary',
            });
            if (!ok) return;

            // 現在表示中の作業項目のうち、コピー元に実績があるものだけを対象にする
            const matchedTaskIds = new Set(
                tasks
                    .filter(t => srcRecords.some(r => r.project_task_id === t.id))
                    .map(t => t.id)
            );
            if (matchedTaskIds.size === 0) {
                showToast(`${sourceDate} の実績はありましたが、現在の作業項目と一致するものがありませんでした。`, 'warning');
                return;
            }

            setTasks(prev => prev.map(t => {
                if (!matchedTaskIds.has(t.id)) return t;
                const srcForTask = srcRecords.filter(r => r.project_task_id === t.id);
                const time_slots = srcForTask.map((r, i) => {
                    const start = formatTimeDisplay(r.start_time) || '';
                    const end = formatTimeDisplay(r.end_time) || '';
                    return {
                        slot_id: `copy-${Date.now()}-${t.id}-${i}`,
                        record_id: null,
                        start_time: start,
                        end_time: end,
                        is_overnight: inferOvernight(start, end),
                    };
                });
                // この日に保存済みの枠は入力欄から消えるので、送信時に削除する（残すと二重計上になる）。
                // 管理者が時間数だけで入力した行は作業員の入力ではないので、消さずに残す
                const hoursOnlySlots = t.time_slots.filter(s => s.hours_only && s.record_id);
                const replacedRecordIds = t.time_slots
                    .filter(s => s.record_id && !s.hours_only)
                    .map(s => s.record_id);
                return {
                    ...t,
                    time_slots: [...time_slots, ...hoursOnlySlots],
                    deleted_record_ids: [...new Set([...(t.deleted_record_ids || []), ...replacedRecordIds])],
                    today_note: srcForTask[0].note || '',
                    work_allowance: srcForTask[0].work_allowance || false,
                };
            }));

            setHasUnsavedChanges(true);
            showToast(`${sourceDate} の作業を${matchedTaskIds.size}件コピーしました。内容を確認して送信してください。`, 'success');
        } catch (e) {
            console.error('Copy previous day error:', e);
            showToast('前日の作業のコピーに失敗しました。', 'error');
        } finally {
            setIsCopyingPreviousDay(false);
        }
    };

    // 仮 id に UUID を使い、保存時にそのまま DB の id にする（応答が届かず再送しても二重登録にならない）
    const addSubcontractor = () => { setHasUnsavedChanges(true); setSubcontractors(prev => [...prev, { id: 'temp-' + newClientUuid(), company_name: '', worker_count: 1 }]); };
    const updateSubcontractor = (id, field, value) => { setHasUnsavedChanges(true); setSubcontractors(prev => prev.map(s => s.id === id ? { ...s, [field]: value } : s)); };
    const removeSubcontractor = (id) => {
        setHasUnsavedChanges(true);
        if (!String(id).startsWith('temp-')) setDeletedSubcontractorIds(prev => [...prev, id]);
        setSubcontractors(prev => prev.filter(s => s.id !== id));
    };

    const handleAddNewTask = async () => {
        if (blockWhileSaving()) return;
        if (!selectedProjectId) return;
        
        const project = projects.find(p => p.id === Number(selectedProjectId));
        const isForeman = project && project.foreman_worker_id === loggedInWorker.id;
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
            const newTaskOrder = tasks.length > 0 ? Math.max(...tasks.map(t => t.order || 0)) + 1 : 1;
            const ins = await insertProjectTask({
                projectId: selectedProjectId,
                name: taskName.trim(),
                order: newTaskOrder,
                workerId: loggedInWorker.id,
                workerName: loggedInWorker.name,
            });
            setTasks(prev => [...prev, {
                id: ins.id, name: ins.name, target_hours: ins.target_hours, progress_percentage: ins.progress_percentage, order: ins.order,
                saved_progress: ins.progress_percentage ?? null,
                time_slots: [{ slot_id: `new-${Date.now()}`, record_id: null, start_time: '', end_time: '', is_overnight: false }],
                deleted_record_ids: [], today_note: '', work_allowance: false,
            }]);
            setHasUnsavedChanges(true);
        } catch (e) { console.error(e); showToast(describeSaveError(e, { action: '作業項目を追加', fallback: '作業項目の追加に失敗しました。' }), 'error'); }
        finally { setIsLoading(false); }
    };

    // ========== 自動保存 (オートセーブ) ==========
    // 現場×日付 単位でキューに保存するため、他の現場/日付の未送信ドラフトは上書きされない
    useEffect(() => {
        if (hasUnsavedChanges && selectedProjectId && tasks.length > 0) {
            const epoch = autosaveEpochRef.current;
            const timer = setTimeout(() => {
                if (autosaveEpochRef.current !== epoch) return;
                const { entry } = upsertDraft({
                    workerName: loggedInWorker?.name,
                    workerId: loggedInWorker?.id,
                    selectedProjectId,
                    selectedDate,
                    tasks,
                    subcontractors,
                    deletedSubcontractorIds,
                    breakDurations: dailyBreakSettings?.durations,
                    overtimeReason,
                    departureTime: departureInput,
                    isAutoSaved: true,
                });
                // 自動保存の失敗（容量超過など）はここでは通知しない。
                // 1秒ごとに走るのでトーストが鳴り続けてしまう。
                // 送信時の失敗は下の catch で必ず通知される。
                setDraftQueue(prev => upsertIntoQueue(prev, entry));
            }, 1000);
            return () => clearTimeout(timer);
        }
    }, [tasks, subcontractors, deletedSubcontractorIds, dailyBreakSettings, overtimeReason, departureInput, hasUnsavedChanges, selectedProjectId, selectedDate, loggedInWorker]);

    // ========== 時間自動計算 (各タスク×各スロット) ==========
    const defaultBreakDurations = getStandardBreakDurations(selectedDate);
    const effectiveBreakDurations = dailyBreakSettings?.workerName === loggedInWorker?.name && dailyBreakSettings?.date === selectedDate
        ? dailyBreakSettings.durations
        : defaultBreakDurations;
    // 早出の新しいルール（docs/specs/early-overtime-travel.md）。適用開始日以降は、現場の条件の内側だけが承認不要の早出
    const earlyRuleActive = isEarlyRuleActive(selectedDate, earlyRuleStartDate);
    const selectedProjectInfo = projects.find(p => String(p.id) === String(selectedProjectId));
    const selectedAllowedStart = selectedProjectInfo?.work_start_allowed_time ? formatTimeDisplay(selectedProjectInfo.work_start_allowed_time) : null;
    const tasksWithCalculation = useMemo(() => {
        return tasks.map(t => {
            const slotCalcs = t.time_slots.map(slot => {
                if (slot.start_time && slot.end_time) {
                    const c = calculateWorkHours(slot.start_time, slot.end_time, selectedDate, slot.is_overnight, effectiveBreakDurations,
                        { active: earlyRuleActive, allowedStart: selectedAllowedStart });
                    return { ...c, has_input: true };
                }
                // 管理者が時間数だけで入れた行は、保存済みの時間数で数える（入力欄は空なので has_input は false のまま。
                // 送信ではこの行を消さず、書き換えもしない）
                if (slot.hours_only && !slot.start_time && !slot.end_time && slot.saved_hours != null) {
                    const overtime = Number(slot.saved_overtime_hours) || 0;
                    const early = Math.min(overtime, Number(slot.saved_early_overtime_hours) || 0);
                    return { netWorkHours: Number(slot.saved_hours) || 0, overtimeHours: overtime, earlyOvertimeHours: early, earlyUnapprovedHours: 0, lateOvertimeHours: Math.round((overtime - early) * 100) / 100, regularHours: 0, breakMinutes: 0, grossMinutes: 0, has_input: false };
                }
                return { netWorkHours: 0, overtimeHours: 0, earlyOvertimeHours: 0, earlyUnapprovedHours: 0, lateOvertimeHours: 0, regularHours: 0, breakMinutes: 0, grossMinutes: 0, has_input: false };
            });
            const total_hours = slotCalcs.reduce((s, c) => s + c.netWorkHours, 0);
            const total_overtime = slotCalcs.reduce((s, c) => s + c.overtimeHours, 0);
            // 承認不要の早出と、職長の承認が要る時間外（終業後の残業 + 条件外の早出）
            const total_early = slotCalcs.reduce((s, c) => s + c.earlyOvertimeHours, 0);
            const total_late = slotCalcs.reduce((s, c) => s + c.lateOvertimeHours, 0);
            const total_early_unapproved = slotCalcs.reduce((s, c) => s + (c.earlyUnapprovedHours || 0), 0);
            const total_break = slotCalcs.reduce((s, c) => s + c.breakMinutes, 0);
            const has_any_input = slotCalcs.some(c => c.has_input);
            return { ...t, slotCalcs, total_hours: Math.round(total_hours * 100) / 100, total_overtime: Math.round(total_overtime * 100) / 100, total_early: Math.round(total_early * 100) / 100, total_late: Math.round(total_late * 100) / 100, total_early_unapproved: Math.round(total_early_unapproved * 100) / 100, total_break, has_any_input };
        });
    }, [tasks, selectedDate, effectiveBreakDurations, earlyRuleActive, selectedAllowedStart]);

    // ========== 会社出発時間（遠方の現場の早出） ==========
    // 現場①（その日のいちばん早い開始の現場）のときだけ欄を出す
    const thisFirstStart = tasks.reduce((first, t) => t.time_slots.reduce((f, slot) => {
        if (!slot.start_time || !slot.end_time) return f;
        return f === null || toMinutes(slot.start_time) < toMinutes(f) ? slot.start_time : f;
    }, first), null);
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
        restoreSeqRef.current += 1;
        const sameDate = draft.selectedDate === selectedDate;
        const sameProject = String(draft.selectedProjectId) === String(selectedProjectId);
        pendingRestoreRef.current = (sameDate && sameProject) ? null : {
            projectId: String(draft.selectedProjectId),
            date: draft.selectedDate,
            loadApplied: sameDate && sameProject,
            breakApplied: sameDate,
            // 理由を持たない古い下書きでは、切替先の現場の理由を DB から読む
            hasReason: typeof draft.overtimeReason === 'string',
        };
        setIsLoadingBreakSettings(false);
        setBreakSettingsLoadFailed(false);
        setSelectedProjectId(draft.selectedProjectId);
        setSelectedDate(draft.selectedDate);
        setTasks(applyTaskOrder(draft.tasks || [], draft.selectedProjectId));
        setDailyBreakSettings({
            workerName: loggedInWorker.name,
            date: draft.selectedDate,
            durations: resolveSavedBreakDurations(draft.breakDurations, draft.selectedDate),
        });
        setSubcontractors(draft.subcontractors || []);
        setDeletedSubcontractorIds(draft.deletedSubcontractorIds || []);
        // 古い下書きには理由が無い。その場合は入力欄の理由をそのまま残す
        if (typeof draft.overtimeReason === 'string') setOvertimeReason(draft.overtimeReason);
        // 出発時間を持つ下書きは、出発時間の読み込みの後に入力欄へ戻す
        if (typeof draft.departureTime === 'string') {
            restoredDepartureRef.current = { date: draft.selectedDate, projectId: String(draft.selectedProjectId), value: draft.departureTime };
            // 同じ現場・日付なら、読み込み済みの出発時間の上にそのまま戻す（切り替えが無いので同期の処理は走らない）
            if (sameDate && sameProject && dayDeparture.loaded
                && dayDeparture.key === `${loggedInWorker.id}|${draft.selectedDate}`) {
                restoredDepartureRef.current = null;
                setDepartureInput(draft.departureTime);
            }
        }
        setHasUnsavedChanges(true);
        showToast('下書きを復元しました。内容を確認し「実績を送信」ボタンを押してください。', 'success');
    };

    // 「破棄して切替／移動」を選んだときに、いまの 現場+日付 の自動保存も消す。
    // 残すと、元の現場・日付に戻ったときに「送信前の入力があります」と出て、捨てたはずの入力が戻って見える。
    // 通信エラーで退避した下書き（isAutoSaved でないもの）は送れていない記録なので残す。
    const discardCurrentAutosave = () => {
        // 予約済みの自動保存が、破棄した入力を書き戻さないようにする
        autosaveEpochRef.current += 1;
        if (!loggedInWorker || !selectedProjectId) return;
        // state の draftQueue は確認ダイアログを開く前のもの。開いている間（入力の 1 秒後）に
        // 自動保存が書かれていることがあるので、localStorage の最新のキューから探す
        const current = getDraftQueue().find(d => d.isAutoSaved
            && isSameDraftTarget(d, selectedProjectId, selectedDate, loggedInWorker.name, loggedInWorker.id));
        if (!current) return;
        const { queue, saved } = removeDraft(selectedProjectId, selectedDate, loggedInWorker.name, loggedInWorker.id);
        setDraftQueue(queue);
        if (!saved) {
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
        const { queue, saved } = removeDraft(draft.selectedProjectId, draft.selectedDate, draft.workerName, draft.workerId);
        setDraftQueue(queue);
        if (!saved) {
            showToast('下書きの破棄を保存できませんでした。次回起動時に復活する可能性があります。', 'error');
        }
    };

    const updateDailyBreakDuration = (index, duration) => {
        setDailyBreakSettings(current => {
            const currentDurations = current?.workerName === loggedInWorker.name && current?.date === selectedDate
                ? current.durations
                : getStandardBreakDurations(selectedDate);
            return {
                workerName: loggedInWorker.name,
                date: selectedDate,
                durations: currentDurations.map((value, i) => i === index ? duration : value),
            };
        });
        setHasUnsavedChanges(true);
    };

    // ========== 入力済み現場レコードの削除 ==========
    const handleDeleteProjectRecords = async (project) => {
        if (blockWhileSaving()) return;
        const dateLabel = new Date(selectedDate + 'T00:00:00').toLocaleDateString('ja-JP', { month: 'long', day: 'numeric' });
        const isSelectedProject = String(selectedProjectId) === String(project.id);
        // 削除済みの記録を指す下書きを残すと、復元・送信で記録がよみがえる。下書きも一緒に消すので、その旨を伝える
        const hasDraft = draftQueue.some(d => isSameDraftTarget(d, project.id, selectedDate, loggedInWorker.name, loggedInWorker.id));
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
                workerName: loggedInWorker.name,
                date: selectedDate,
            });
            deleted = true;

            // 削除した現場が現在選択中なら入力欄をリセットする。
            // 予約済みの自動保存は削除前の入力（削除済みの record_id）を持つので、世代を上げて書き込ませない
            if (isSelectedProject) {
                autosaveEpochRef.current += 1;
                setTasks(prev => prev.map(t => ({
                    ...t,
                    time_slots: [{ slot_id: `new-${Date.now()}-${t.id}`, record_id: null, start_time: '', end_time: '', is_overnight: false }],
                    deleted_record_ids: [],
                    today_note: '',
                    work_allowance: false,
                })));
                setOvertimeReason('');
                setHasUnsavedChanges(false);
            }

            // この現場・日付の下書きは削除済みの record_id を持つため、残すと復元・送信で記録がよみがえる
            setDraftQueue(removeDraft(project.id, selectedDate, loggedInWorker.name, loggedInWorker.id).queue);
            // 承認申請も一緒に消えるので、職長の承認待ち一覧を取り直す
            loadPendingApprovals();
            loadPendingAllowanceApprovals();

            // 消した記録がオフライン用のキャッシュに残らないようにする（空になった現場も空で書き直す）。
            // 取り直せなかったときに古い内容を残さないよう、先に消しておく
            refreshDailyRecordCaches(loggedInWorker.id, selectedDate, [String(project.id)], null);

            // その現場への会社出発時間も DB で一緒に消えたので、読み直す（古い版のまま送ると競合で止まる）
            try {
                const [latestDeparture] = await fetchDeparturesForWorker(loggedInWorker.name, selectedDate, selectedDate);
                writeCache(`worker-departure-${loggedInWorker.id}-${selectedDate}`, latestDeparture ?? null);
                setDayDeparture({ key: `${loggedInWorker.id}|${selectedDate}`, row: latestDeparture ?? null, loaded: true });
            } catch (e) {
                console.error('Departure reload after delete failed:', e);
                setDayDeparture({ key: `${loggedInWorker.id}|${selectedDate}`, row: null, loaded: false });
                showToast('会社出発時間を読み込めませんでした。日付を選び直してください。', 'error');
            }

            // workerDailyAllRecords を再取得
            const latestDailyRecords = await fetchWorkerDailyRecords(loggedInWorker.name, selectedDate);
            setWorkerDailyAllRecords(latestDailyRecords);
            refreshDailyRecordCaches(loggedInWorker.id, selectedDate, [String(project.id)], latestDailyRecords);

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

    // ========== 送信 ==========
    const handleSubmit = async () => {
        if (!selectedProjectId || tasks.length === 0) return;
        
        let hasValidationError = false;

        // 片方未入力チェック & 異常時間チェック
        for (const t of tasks) {
            for (let j = 0; j < t.time_slots.length; j++) {
                const slot = t.time_slots[j];
                const tc = tasksWithCalculation.find(calcItem => calcItem.id === t.id);
                const sc = tc ? tc.slotCalcs[j] : { netWorkHours: 0 };
                
                if ((slot.start_time && !slot.end_time) || (!slot.start_time && slot.end_time)) {
                    showToast(`「${t.name}」の作業時間が片方しか入力されていません。`, 'error');
                    hasValidationError = true;
                }
                if (slot.start_time && slot.end_time && slot.start_time === slot.end_time) {
                    showToast(`「${t.name}」の開始時刻と終了時刻が同じです。`, 'error');
                    hasValidationError = true;
                }
                if (!(slot.hours_only && !slot.start_time) && sc.netWorkHours > 16) {
                    showToast(`「${t.name}」の実働時間が16時間を超えています。入力内容を確認してください。`, 'error');
                    hasValidationError = true;
                }
            }
        }
        
        if (subcontractors.some(s => s.company_name && (s.worker_count <= 0 || !Number.isInteger(Number(s.worker_count))))) {
            showToast('協力業者の人数は1以上の整数を入力してください。', 'error');
            hasValidationError = true;
        }

        if (showDepartureField && departureInput) {
            if (!thisFirstStart) {
                showToast('会社出発時間を入れるときは、この現場の作業時間も入力してください。', 'error');
                hasValidationError = true;
            } else if (toMinutes(departureInput) >= toMinutes(thisFirstStart)) {
                showToast(`会社出発時間は、この現場の作業開始（${thisFirstStart}）より前にしてください。`, 'error');
                hasValidationError = true;
            }
        }

        if (hasValidationError) return;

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
        const submitTarget = { workerId: loggedInWorker.id, projectId: String(selectedProjectId), date: selectedDate };
        const isStillSubmitTarget = () => {
            const current = currentTargetRef.current;
            return current.workerId === submitTarget.workerId
                && current.projectId === submitTarget.projectId
                && current.date === submitTarget.date;
        };
        try {
            const targetDate = selectedDate;
            const project = projects.find(p => p.id === Number(selectedProjectId));
            const isForeman = project && project.foreman_worker_id === loggedInWorker.id;
            const dailyRecordsForBreakRecalc = await fetchWorkerDailyRecords(loggedInWorker.name, targetDate);

            // 端末のキャッシュから読んだ行が、サーバーではもう消されていることがある（自分が別の端末で消した・送り直した等）。
            // そのまま送ると「消えていたら追加し直す」処理で消した日報が復活し、二重に計上されるので送信を止める
            const serverRecordIds = new Set(dailyRecordsForBreakRecalc.map(r => String(r.id)));
            const hasVanishedCachedRecord = tasks.some(t => t.time_slots.some(slot =>
                slot.from_cache && slot.record_id && !serverRecordIds.has(String(slot.record_id))
            ));
            if (hasVanishedCachedRecord) {
                showToast('この日の記録が、電波が無い間に別の端末か管理画面で変わっています。日付か現場を選び直して最新の内容を読み込み、入力し直してください。', 'error');
                return;
            }

            // --- 1件ずつの逐次 await（N+1）を避け、操作種別ごとにまとめて実行する ---
            const deleteIds = [];          // 削除する TaskRecords の id
            const updateOps = [];          // { id, data } 更新対象
            const insertPayloads = [];     // 新規 insert する行
            const insertSlotKeys = [];     // insertPayloads と並列：返り id を書き戻すスロットのキー
            const updateSlotKeys = new Map(); // 更新対象の record_id → スロットのキー（追加し直しの id 書き戻し用）
            const clearedSlotKeys = new Set(); // 空にされ、既存レコードを削除するスロットのキー
            const slotKey = (taskId, slotId) => `${taskId}:${slotId}`;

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
            const otherProjectOvertimeTotals = new Map();
            dailyRecordsForBreakRecalc.forEach(record => {
                if (String(record.project_id) === String(selectedProjectId)) return;
                const projectKey = String(record.project_id);
                if (!otherProjectOvertimeTotals.has(projectKey)) otherProjectOvertimeTotals.set(projectKey, 0);
                if (!record.start_time || !record.end_time) {
                    otherProjectOvertimeTotals.set(projectKey, otherProjectOvertimeTotals.get(projectKey) + splitRecordOvertime(record).late);
                    return;
                }
                const startTime = formatTimeDisplay(record.start_time);
                const endTime = formatTimeDisplay(record.end_time);
                const isOvernight = inferOvernight(startTime, endTime);
                const otherProject = projects.find(p => String(p.id) === projectKey);
                const calculated = calculateWorkHours(startTime, endTime, targetDate, isOvernight, effectiveBreakDurations, {
                    active: earlyRuleActive,
                    allowedStart: otherProject?.work_start_allowed_time ? formatTimeDisplay(otherProject.work_start_allowed_time) : null,
                });
                otherProjectOvertimeTotals.set(projectKey, otherProjectOvertimeTotals.get(projectKey) + calculated.lateOvertimeHours);
                if (!currentProjectIds.has(record.id) && !deletedRecordIds.has(record.id)) {
                    updateOps.push({
                        id: record.id,
                        data: { hours: calculated.netWorkHours, overtime_hours: calculated.overtimeHours },
                    });
                }
            });

            // 協力業者（職長のみ）
            const subcontractorUpdates = [];
            const subInsertPayloads = [];
            if (isForeman) {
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
            }

            // 残業承認の同期対象（この現場は理由つき、休憩再計算で残業が変わる他現場は理由を維持）
            // 承認が要るのは、終業後の残業と条件外の早出（作業・会社出発）。条件内の早出は承認申請に含めない。
            // 承認申請の時間は DB が保存済みの日報から求める（ここで求めた値は承認済みが戻るかの判定に使うだけ）
            const round2 = (value) => Math.round(value * 100) / 100;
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
                worker_name: loggedInWorker.name,
                worker_id: loggedInWorker.id,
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
                writeCache(`worker-departure-${loggedInWorker.id}-${targetDate}`, savedDeparture);
                if (isStillSubmitTarget()) {
                    setDayDeparture({ key: `${loggedInWorker.id}|${targetDate}`, row: savedDeparture, loaded: true });
                }
            }
            // 保存後の版（この日の全現場の行）を覚え、次の送信で使う
            if (versions) rememberRecordVersions(Object.entries(versions).map(([id, updatedAt]) => ({ id, updated_at: updatedAt })));
            const sentProgress = new Map(progressPayload.map(p => [p.id, p.progress_percentage]));

            // 返り順は inserts と一致するため id を書き戻す（state は直接書き換えず、新しいオブジェクトで更新する）
            const insertedIdByKey = new Map();
            insertedIds.forEach((id, k) => {
                if (insertSlotKeys[k]) insertedIdByKey.set(insertSlotKeys[k], id);
            });
            // 元の行が消えていて追加し直した分も、新しい id に差し替える
            remapped.forEach(({ old_id, new_id }) => {
                const key = updateSlotKeys.get(old_id);
                if (key) insertedIdByKey.set(key, new_id);
            });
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
            fetchDayOvertimeApproval(savedProjectId, loggedInWorker.name, targetDate)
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
                setTasks(prev => prev.map(t => {
                    if (!savedTaskIds.has(t.id)) return t;
                    return {
                        ...t,
                        deleted_record_ids: [],
                        // 送った進捗が DB の値になった
                        ...(sentProgress.has(t.id) ? { saved_progress: sentProgress.get(t.id) } : {}),
                        time_slots: t.time_slots.map(s => {
                            const key = slotKey(t.id, s.slot_id);
                            // 送信が通ったので、キャッシュから読んだ行の印は外す
                            const { from_cache: _fromCache, ...rest } = s;
                            if (insertedIdByKey.has(key)) return { ...rest, record_id: insertedIdByKey.get(key) };
                            if (clearedSlotKeys.has(key)) return { ...rest, record_id: null };
                            return rest;
                        }),
                    };
                }));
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
                        setSubcontractors(freshSubs || []);
                        setDeletedSubcontractorIds([]);
                    }
                    // 保存で変わった協力業者費（トリガーによる単価コピー・暫定契約を含む）を取り直す
                    const { data: costData, error: costError } = await fetchProjectSubcontractCostResult(selectedProjectId, loggedInWorker.id, loggedInWorker.name);
                    if (!costError && costData != null && isStillSubmitTarget()) setServerSubcontractCost(Number(costData));
                } catch (e) {
                    console.error('Refresh subcontractors failed:', e);
                    showToast('日報は保存しましたが、協力業者の一覧を取り直せませんでした。画面を開き直してから再度送信してください。', 'warning');
                }
            }

            // 休憩設定は save_daily_report が日報と同じトランザクションで保存する。
            // DB が古く保存しなかったとき（breakSaved が false）だけ、別のリクエストで保存する。失敗しても日報の保存は成功扱い。
            let breakSaveFailed = false;
            try {
                if (!breakSaved) await saveWorkerDailyBreakSettings(loggedInWorker.name, targetDate, effectiveBreakDurations);
                writeCache(`worker-break-settings-${loggedInWorker.id}-${targetDate}`, { break_durations: effectiveBreakDurations });
                if (isStillSubmitTarget()) {
                    setDailyBreakSettings({ workerName: loggedInWorker.name, date: targetDate, durations: effectiveBreakDurations });
                    setBreakSettingsLoadFailed(false);
                }
            } catch (e) {
                console.error('Break settings save error:', e);
                breakSaveFailed = true;
                showToast('日報は保存しましたが、休憩設定の保存に失敗しました。もう一度送信してください。', 'warning');
            }

            // リフレッシュ（保存は成功済み。失敗しても保存自体は成功扱いにする）
            let latestDailyRecords = dailyRecordsForBreakRecalc;
            let refreshedDailyRecords = null;
            try {
                latestDailyRecords = await fetchWorkerDailyRecords(loggedInWorker.name, targetDate);
                refreshedDailyRecords = latestDailyRecords;
                if (isStillSubmitTarget()) {
                    setWorkerDailyAllRecords(latestDailyRecords);
                    setWorkerDailyRecordsKey(`${loggedInWorker.id}|${targetDate}`);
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
            refreshDailyRecordCaches(loggedInWorker.id, targetDate, touchedProjectIds, refreshedDailyRecords);

            // 送信は成功しているので、下書きの掃除に失敗しても送信自体はエラーにしない。
            setDraftQueue(removeDraft(selectedProjectId, selectedDate, loggedInWorker.name, loggedInWorker.id).queue);
            if (isStillSubmitTarget()) {
                // 承認申請や休憩設定の保存に失敗したときは「未送信」のままにして、もう一度送れるようにする
                // （下書きは自動保存が送信後の内容で作り直す）
                setHasUnsavedChanges(approvalSyncFailed || breakSaveFailed);
            }

            const breakSummary = effectiveBreakDurations.map((duration, index) => {
                const labels = ['10時', '昼', '15時'];
                return `${labels[index]}${duration}分`;
            }).join('・');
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
                const { entry, saved } = upsertDraft({
                    workerName: loggedInWorker.name,
                    workerId: loggedInWorker.id,
                    selectedProjectId,
                    selectedDate,
                    tasks,
                    subcontractors,
                    deletedSubcontractorIds,
                    breakDurations: effectiveBreakDurations,
                    overtimeReason,
                    departureTime: departureInput,
                });
                setDraftQueue(prev => upsertIntoQueue(prev, entry));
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
    const overtimeApproverLabel = overtimeApprover.kind === 'self'
        ? '自分（自己承認）'
        : overtimeApprover.kind === 'site_manager'
            ? `${overtimeApprover.name || '未設定'}（現場管理者）`
            : overtimeApprover.kind === 'foreman'
                ? `${overtimeApprover.name || '未設定'}（職長）`
                : '未設定';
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
        // 協力業者費は DB の集計（常用 + 請負）を使う。記録は単価を含まないビューから読むため（マイグレーションC）
        // 記録からは計算できない。集計を取れないときは、協力業者費を 0 とした粗利を出さず「不明」にする
        const summary = summarizeTaskCosts(items, hourlyWage, []);
        foremanSummary = {
            totalTarget: summary.totalTarget,
            totalActual: summary.totalActual,
            overallProgress: Math.round(summary.overallProgress),
            predictedProfitLoss: serverSubcontractCost == null
                ? null
                : Math.round(summary.predictedProfitLoss - serverSubcontractCost),
        };
    }

    const seasonLabel = seasonConfig.label;
    const scheduledStartStr = `${Math.floor(seasonConfig.scheduledStart / 60)}:${String(seasonConfig.scheduledStart % 60).padStart(2, '0')}`;
    const scheduledEndStr = `${Math.floor(seasonConfig.scheduledEnd / 60)}:${String(seasonConfig.scheduledEnd % 60).padStart(2, '0')}`;

    // 'YYYY-MM-DD' を days 日ずらす
    const shiftDateStr = (dateStr, days) => {
        const d = new Date(dateStr + 'T00:00:00');
        d.setDate(d.getDate() + days);
        return toDateStr(d);
    };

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
        <div className="min-h-screen bg-slate-100 font-sans text-slate-900 pb-24">
            {/* 青いヘッダーと作業日の切替を1つの固定ブロックにする。
                ヘッダーのボタンが折り返して高さが変わっても、日付の行がずれたり隠れたりしない */}
            <div className="sticky top-0 z-40 shadow-md">
            {/* スマホ幅ではボタンをアイコンだけにして1行に収める（文字は sm 以上で表示。名前は aria-label / title で伝える） */}
            <header className="bg-blue-600 text-white px-3 py-2 sm:p-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <HardHat size={20} className="shrink-0 hidden sm:block" />
                    <span className="font-bold text-base sm:text-lg leading-none truncate">{loggedInWorker.name}</span>
                </div>
                <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                    <button
                        onClick={handleCopyPreviousDay}
                        disabled={isCopyingPreviousDay || isSaving}
                        aria-label="前日の作業をコピー"
                        title="直前に入力実績がある日の作業をコピー"
                        className="flex items-center justify-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 w-10 h-10 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg text-sm font-bold transition shrink-0"
                    >
                        {isCopyingPreviousDay ? <Loader2 size={18} className="animate-spin" /> : <CopyPlus size={18} />}
                        <span className="hidden sm:inline">前日の作業をコピー</span>
                    </button>
                    <button
                        onClick={() => setShowAssignmentChart(true)}
                        aria-label="配置表を表示"
                        title="配置表を表示"
                        className="flex items-center justify-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 w-10 h-10 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg text-sm font-bold transition shrink-0"
                    >
                        <CalendarDays size={18} />
                        <span className="hidden sm:inline">配置表</span>
                    </button>
                    <button
                        onClick={handleExportReportPDF}
                        disabled={isExportingPDF}
                        aria-label="日報出力"
                        title="日報出力"
                        className="flex items-center justify-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 w-10 h-10 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg text-sm font-bold transition shrink-0"
                    >
                        {isExportingPDF ? <Loader2 size={18} className="animate-spin" /> : <FileText size={18} />}
                        <span className="hidden sm:inline">日報出力</span>
                    </button>
                    <button
                        onClick={handleDownloadReportPDF}
                        disabled={isDownloadingPDF}
                        aria-label="日報PDF保存"
                        title="日報PDF保存"
                        className="flex items-center justify-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 w-10 h-10 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg text-sm font-bold transition shrink-0"
                    >
                        {isDownloadingPDF ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
                        <span className="hidden sm:inline">PDF保存</span>
                    </button>
                    <div
                        className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold shrink-0 ${isOnline ? 'bg-blue-700' : 'bg-orange-500'}`}
                        title={isOnline ? 'オンライン' : 'オフライン'}
                    >
                        {isOnline ? <Wifi size={14} aria-label="オンライン" /> : <WifiOff size={14} aria-label="オフライン" />}
                        {!isOnline && <span className="hidden sm:inline">オフライン</span>}
                    </div>
                    {notifiableDraftQueue.length > 0 && (
                        <div
                            className="flex items-center gap-1 bg-orange-500 px-2 py-1 rounded-lg text-xs font-bold shrink-0"
                            title={`未送信の下書き ${notifiableDraftQueue.length}件`}
                        >
                            <AlertCircle size={14} /> {notifiableDraftQueue.length}
                        </div>
                    )}
                    {isPersonalWorker && (
                        <button
                            onClick={() => setShowPasswordChange(true)}
                            aria-label="パスワード変更"
                            title="パスワード変更"
                            className="flex items-center justify-center gap-1 bg-blue-700 hover:bg-blue-800 w-10 h-10 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg text-sm font-bold transition shrink-0"
                        >
                            <KeyRound size={18} />
                            <span className="hidden sm:inline">パスワード</span>
                        </button>
                    )}
                    <button onClick={handleLogout} aria-label="ログアウト" title="ログアウト" className="flex items-center justify-center gap-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 w-10 h-10 sm:w-auto sm:h-auto sm:px-3 sm:py-1.5 rounded-lg text-sm font-bold transition shrink-0"><LogOut size={18} /><span className="hidden sm:inline">ログアウト</span></button>
                </div>
            </header>
            {/* 担当者: 入力する作業員の切り替え（本人以外なら代理入力の帯として目立たせる） */}
            {isStaff && (
                <div className={`text-sm font-bold px-3 py-1.5 flex items-center justify-center gap-2 ${isProxyMode ? 'bg-amber-400 text-amber-950' : 'bg-slate-200 text-slate-700'}`}>
                    <UserCog size={16} aria-hidden="true" />
                    <span role="status">{isProxyMode ? '代理入力中：' : '入力する作業員：'}</span>
                    <select
                        value={String(loggedInWorker.id)}
                        onChange={(e) => handleSwitchWorker(e.target.value)}
                        disabled={isSaving}
                        aria-label="入力する作業員"
                        title="入力する作業員を切り替える"
                        className="bg-white/90 border border-black/10 rounded-md px-2 py-0.5 font-bold text-sm max-w-[60vw]"
                    >
                        {!workers.some(w => String(w.id) === String(loggedInWorker.id)) && (
                            <option value={String(loggedInWorker.id)}>{loggedInWorker.name}</option>
                        )}
                        {workers.map(w => <option key={w.id} value={String(w.id)}>{w.name}</option>)}
                    </select>
                    {isProxyMode && <span>さん</span>}
                </div>
            )}
            <div className="bg-slate-100 border-b border-slate-200">
                <div className="max-w-lg mx-auto px-4 py-2 flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => changeSelectedDate(shiftDateStr(selectedDate, -1))}
                        disabled={isSaving}
                        aria-label="前日に移動"
                        title="前日に移動"
                        className="shrink-0 w-12 h-12 flex items-center justify-center bg-white border-2 border-blue-200 text-blue-600 rounded-xl font-bold text-lg active:scale-95 transition shadow-sm"
                    >
                        ◀
                    </button>
                    <div className="relative flex-1 min-w-0">
                        <input type="date" value={selectedDate} aria-label="作業日" disabled={isSaving}
                            onChange={(e) => changeSelectedDate(e.target.value)}
                            className="w-full h-12 bg-white border-2 border-blue-200 text-slate-800 px-3 max-[359px]:px-2 rounded-xl font-bold text-lg max-[359px]:text-sm outline-none focus:border-blue-500 shadow-sm appearance-none" />
                        {(() => {
                                const dow = new Date(selectedDate + 'T00:00:00').getDay();
                                if (Number.isNaN(dow)) return null;
                                const color = dow === 0 ? 'text-red-600' : dow === 6 ? 'text-blue-600' : 'text-slate-700';
                                return (
                                    <span className={`absolute right-14 max-[359px]:right-10 top-1/2 -translate-y-1/2 pointer-events-none font-bold text-lg max-[359px]:text-sm ${color}`} data-testid="selected-weekday">
                                        ({'日月火水木金土'[dow]})
                                    </span>
                                );
                            })()}
                    </div>
                    <button
                        type="button"
                        onClick={() => changeSelectedDate(shiftDateStr(selectedDate, 1))}
                        disabled={isSaving}
                        aria-label="翌日に移動"
                        title="翌日に移動"
                        className="shrink-0 w-12 h-12 flex items-center justify-center bg-white border-2 border-blue-200 text-blue-600 rounded-xl font-bold text-lg active:scale-95 transition shadow-sm"
                    >
                        ▶
                    </button>
                </div>
            </div>
            </div>

            <main className="p-4 max-w-lg mx-auto">
                {approvalNotices.length > 0 && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 mb-4 shadow-sm" role="status">
                        <div className="flex items-center gap-2 text-emerald-700 font-bold mb-2 text-sm">
                            <BellRing size={18} /> 承認されました（{approvalNotices.length}件）
                        </div>
                        <ul className="space-y-1.5 mb-3">
                            {approvalNotices.map(n => {
                                const projectName = projects.find(p => String(p.id) === String(n.project_id))?.name || '（現場名不明）';
                                const dateLabel = new Date(n.date + 'T00:00:00').toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short' });
                                const content = n.kind === 'overtime'
                                    ? `残業 ${n.hours.toFixed(1)}H`
                                    : `作業手当（${n.task_names.join('・') || '対象作業'}）`;
                                return (
                                    <li key={`${n.kind}-${n.id}`} className="bg-white/70 rounded-lg px-2 py-1.5 text-xs text-slate-700">
                                        <div className="font-bold text-emerald-800">{dateLabel}　{content}</div>
                                        <div className="text-slate-500">{projectName}{n.approved_by ? `｜承認: ${n.approved_by}` : ''}</div>
                                    </li>
                                );
                            })}
                        </ul>
                        {/* 代理入力中は本人が見ていないので「確認した」を出さない */}
                        {!isProxyMode && (
                            <button onClick={handleAcknowledgeNotices} disabled={isAcknowledging}
                                className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold py-2 rounded-lg text-xs transition shadow-sm">
                                {isAcknowledging ? '記録中…' : '確認した'}
                            </button>
                        )}
                    </div>
                )}
                {notifiableDraftQueue.length > 0 && (
                    <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 mb-4 shadow-sm">
                        <div className="flex items-center gap-2 text-orange-700 font-bold mb-2 text-sm">
                            <AlertCircle size={18} /> 未送信のデータが{notifiableDraftQueue.length}件あります
                        </div>
                        <div className="space-y-2">
                            {notifiableDraftQueue.map((draft) => {
                                const projectName = projects.find(p => String(p.id) === String(draft.selectedProjectId))?.name || '（現場名不明）';
                                return (
                                    <div key={draftKeyOf(draft)} className="bg-white/60 rounded-lg p-2">
                                        <p className="text-xs text-orange-600 mb-2 font-medium">
                                            {projectName}（{draft.selectedDate}）<br />
                                            {draft.isAutoSaved ?
                                                (isSameDraftTarget(draft, selectedProjectId, selectedDate, loggedInWorker?.name, loggedInWorker?.id)
                                                    ? `${new Date(draft.timestamp).toLocaleString('ja-JP')} に自動保存した、送信前の入力があります（いまの入力欄には出ていません）。続けるときは復元してください。`
                                                    : `${new Date(draft.timestamp).toLocaleString('ja-JP')} に入力中のデータが自動保存されています。`) :
                                                `${new Date(draft.timestamp).toLocaleString('ja-JP')} に通信エラーで保存されたデータがあります。復元して再送信してください。`}
                                        </p>
                                        <div className="flex gap-2">
                                            <button onClick={() => handleRestoreDraft(draft)} disabled={isSaving} className="flex-1 bg-orange-500 hover:bg-orange-600 text-white font-bold py-2 rounded-lg text-xs transition shadow-sm">
                                                下書きを復元する
                                            </button>
                                            <button onClick={() => handleDiscardDraft(draft)} className="px-3 bg-white text-orange-500 border border-orange-200 hover:bg-orange-100 font-bold py-2 rounded-lg text-xs transition">
                                                破棄
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}

                <div className="mb-6">
                    <div className="flex items-center gap-2 mb-2">
                        <span className={`text-xs font-bold px-2 py-1 rounded-full ${seasonLabel === '夏季' ? 'bg-orange-100 text-orange-700' : 'bg-blue-100 text-blue-700'}`}>{seasonLabel}</span>
                        <span className="text-xs font-bold text-slate-400">定時 {scheduledStartStr}〜{scheduledEndStr}</span>
                    </div>

                    <section className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-3" aria-label="休憩設定">
                        <button type="button" aria-expanded={isBreakSettingsExpanded} aria-controls="worker-break-settings-panel"
                            onClick={() => setIsBreakSettingsExpanded(value => !value)}
                            className="w-full flex items-center justify-between gap-3 text-left">
                            <span className="flex items-center gap-2 min-w-0">
                                <span className="text-sm font-black text-amber-900 shrink-0">休憩設定</span>
                                <span className="text-[10px] font-bold text-amber-700 truncate">
                                    {effectiveBreakDurations.every((duration, index) => duration === defaultBreakDurations[index])
                                        ? '標準設定'
                                        : '変更あり'}
                                </span>
                            </span>
                            <ChevronDown size={18} aria-hidden="true"
                                className={`shrink-0 text-amber-800 transition-transform ${isBreakSettingsExpanded ? 'rotate-180' : ''}`} />
                        </button>
                        {isBreakSettingsExpanded && (
                            <div id="worker-break-settings-panel" className="pt-3">
                                <p className="text-[11px] text-amber-800 mb-3">休憩を短縮・取らなかった時間帯だけ変更してください。</p>
                                <div className="space-y-2">
                                    {seasonConfig.breaks.map((brk, index) => {
                                        const standard = brk.e - brk.s;
                                        const shortDuration = Math.floor((standard / 2) / 15) * 15;
                                        const options = [...new Set([standard, shortDuration, 0])];
                                        const labels = ['10時休憩', '昼休憩', '15時休憩'];
                                        return (
                                            <div key={`${brk.s}-${brk.e}`} className="flex items-center justify-between gap-2">
                                                <span className="text-xs font-bold text-slate-700 w-20 shrink-0">{labels[index]}</span>
                                                <div className="flex gap-1.5 flex-1">
                                                    {options.map(duration => {
                                                        const selected = effectiveBreakDurations[index] === duration;
                                                        const label = duration === 0 ? '取得なし' : duration === standard ? `通常 ${duration}分` : `${duration}分`;
                                                        return (
                                                            <button key={duration} type="button"
                                                                disabled={isLoadingBreakSettings || isSaving}
                                                                aria-label={`${labels[index]}を${label}に設定`}
                                                                aria-pressed={selected}
                                                                onClick={() => updateDailyBreakDuration(index, duration)}
                                                                className={`flex-1 min-h-10 px-2 rounded-lg border text-[11px] font-bold transition disabled:opacity-50 ${selected ? 'bg-amber-600 border-amber-600 text-white shadow-sm' : 'bg-white border-amber-200 text-slate-600 hover:bg-amber-100'}`}>
                                                                {label}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </section>

                    {/* 本日サマリー */}
                    {(() => {
                        const enteredProjectIds = [...new Set(workerDailyAllRecords.map(r => r.project_id))];
                        const enteredCount = enteredProjectIds.length;
                        // 管理者の承認待ちは、今開いている現場に関係なく出す（応援で入る元請けの現場はふだん開いていないことがある）
                        const totalApprovalsWaiting = (isForeman ? pendingApprovals.length + pendingAllowanceApprovals.length : 0)
                            + pendingManagerApprovals.length;
                        const totalDailyNinku = calculateNinku(totalDailyHours, selectedDate);
                        return (
                            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden mb-2">
                                <div className="bg-blue-600 px-4 py-3 flex gap-2 items-center text-white shadow-sm">
                                    <Clock className="shrink-0 w-5 h-5" /><h3 className="font-bold text-sm">本日サマリー</h3>
                                </div>
                                <div className="p-4 bg-slate-50 flex flex-col gap-3">
                                    <div className="grid grid-cols-3 gap-3">
                                        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                                            <div className="text-[10px] font-bold text-slate-500 mb-1">入力済み現場</div>
                                            <div className="text-2xl font-black text-blue-600">{enteredCount}</div>
                                        </div>
                                        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                                            <div className="text-[10px] font-bold text-slate-500 mb-1">合計時間</div>
                                            <div className="text-2xl font-black text-blue-600">{totalDailyHours.toFixed(1)}</div>
                                        </div>
                                        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                                            <div className="text-[10px] font-bold text-slate-500 mb-1">合計人工</div>
                                            <div className="text-2xl font-black text-blue-600">{totalDailyNinku.toFixed(2)}</div>
                                        </div>
                                    </div>
                                    {enteredCount === 0 && (
                                        <div className="text-xs font-bold text-slate-400 text-center">この日はまだ入力がありません</div>
                                    )}
                                    {totalApprovalsWaiting > 0 && (
                                        <div className="flex items-center gap-1.5 bg-orange-50 border border-orange-200 rounded-lg px-3 py-2 text-xs font-bold text-orange-700">
                                            <AlertCircle size={14} className="shrink-0" /> 承認待ちが{totalApprovalsWaiting}件あります
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })()}

                    {/* 入力済み現場の表示 */}
                    {workerDailyAllRecords.length > 0 && (() => {
                        const enteredProjectIds = [...new Set(workerDailyAllRecords.map(r => r.project_id))];
                        const enteredProjects = enteredProjectIds
                            .map(pid => projects.find(p => p.id === Number(pid)))
                            .filter(Boolean);
                        return enteredProjects.length > 0 ? (
                            <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 mb-2">
                                <div className="text-[10px] font-bold text-emerald-600 mb-1">✅ この日に入力済みの現場:</div>
                                <div className="flex flex-wrap gap-1.5">
                                    {enteredProjects.map(p => {
                                        const isActive = String(p.id) === String(selectedProjectId);
                                        return (
                                            <span key={p.id}
                                                className={`inline-flex items-center text-xs font-bold rounded-full border active:scale-95 transition ${isActive
                                                        ? 'bg-blue-100 text-blue-700 border-blue-300'
                                                        : 'bg-white text-slate-600 border-slate-200'
                                                    }`}
                                            >
                                                {/* 現場名 → タップで切り替え */}
                                                <span
                                                    onClick={async () => {
                                                        if (blockWhileSaving()) return;
                                                        if (hasUnsavedChanges && !(await confirm({
                                                            title: '現場の切り替え',
                                                            message: '未送信の入力データがあります。入力内容を破棄して現場を切り替えますか？',
                                                            confirmText: '破棄して切替',
                                                        }))) return;
                                                        if (hasUnsavedChanges) discardCurrentAutosave();
                                                        setHasUnsavedChanges(false);
                                                        setSelectedProjectId(String(p.id));
                                                        writeStorage(projectStorageKey, String(p.id));
                                                    }}
                                                    className="px-2.5 py-1 cursor-pointer hover:opacity-80"
                                                >
                                                    {p.name || '無題の現場'}
                                                </span>
                                                {/* 削除ボタン */}
                                                <button
                                                    onClick={(e) => { e.stopPropagation(); handleDeleteProjectRecords(p); }}
                                                    disabled={isSaving}
                                                    aria-label={`${p.name || '現場'}の入力を削除`}
                                                    title={`${p.name || '現場'}の入力を削除`}
                                                    className={`pr-2 py-1 transition ${isActive ? 'text-blue-400 hover:text-red-500' : 'text-slate-300 hover:text-red-500'}`}
                                                >
                                                    <X size={11} />
                                                </button>
                                            </span>
                                        );
                                    })}
                                </div>
                            </div>
                        ) : null;
                    })()}

                    {/* 時間帯重複の警告 */}
                    {timeOverlapWarnings.length > 0 && (
                        <div className="bg-red-50 border-2 border-red-200 rounded-xl px-3 py-2.5 mb-2">
                            <div className="text-[10px] font-bold text-red-600 mb-1.5 flex items-center gap-1">
                                <AlertCircle size={12} /> 作業時間の重複があります
                            </div>
                            <div className="flex flex-col gap-1">
                                {timeOverlapWarnings.map(w => (
                                    <div key={w.key} className="text-[11px] font-bold text-red-700 bg-red-100 px-2 py-1.5 rounded-lg">
                                        {w.message}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* この日の休み（有給・振休）。現場を選ばなくても入力でき、配置表に記録する */}
                    <DayLeaveSection worker={loggedInWorker} date={selectedDate} isOnline={isOnline} records={workerDailyAllRecords} />

                    <label className="block text-sm font-bold text-slate-600 mb-2">現場を選択</label>
                    <select value={selectedProjectId} disabled={isSaving} onChange={async (e) => {
                        const value = e.target.value;
                        if (blockWhileSaving()) return;
                        if (hasUnsavedChanges && !(await confirm({
                            title: '現場の切り替え',
                            message: '未送信の入力データがあります。入力内容を破棄して現場を切り替えますか？',
                            confirmText: '破棄して切替',
                        }))) return;
                        if (hasUnsavedChanges) discardCurrentAutosave();
                        setHasUnsavedChanges(false);
                        setSelectedProjectId(value);
                        writeStorage(projectStorageKey, value);
                    }}
                        className="w-full bg-white border-2 border-blue-200 text-slate-800 p-4 rounded-xl font-bold text-lg outline-none focus:border-blue-500 shadow-sm appearance-none">
                        <option value="">現場を選ぶ...</option>
                        {projects.filter(p => p.name === COMPANY_TASK_PROJECT_NAME).map(p => (<option key={p.id} value={p.id}>{p.name}</option>))}
                        {/* 有給は「この日の休み」欄で入れる。旧来の有給用の現場は、入力済み現場のチップから過去分を開いたときだけ出す */}
                        {projects.filter(p => LEGACY_LEAVE_PROJECT_NAMES.includes(p.name) && String(p.id) === String(selectedProjectId)).map(p => (<option key={p.id} value={p.id}>{p.name}（過去の入力）</option>))}
                        {projects.filter(p => p.name !== COMPANY_TASK_PROJECT_NAME && !LEGACY_LEAVE_PROJECT_NAMES.includes(p.name) && p.status === PROJECT_STATUS.IN_PROGRESS).map(p => (<option key={p.id} value={p.id}>{p.name || '無題の現場'}</option>))}
                    </select>
                    {/* この現場の消化人工 / 目標人工（全員に表示） */}
                    {selectedProjectId && selectedProjectNinkuLabel && (
                        <div className="mt-2 bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex items-center justify-between shadow-sm" title={NINKU_SOURCE_NOTE}>
                            <div className="flex flex-col">
                                <span className="text-xs font-bold text-slate-500">消化人工 / 目標人工</span>
                                <span className="text-[10px] text-slate-400">配置表の今日までの配置から算出（仮）</span>
                            </div>
                            <div className="text-xl font-black text-slate-800 tabular-nums">
                                {selectedProjectNinkuLabel.replace('/', ' / ')}<span className="text-xs text-slate-400 font-bold ml-1">人工</span>
                            </div>
                        </div>
                    )}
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
                            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden mb-2">
                                <div className="bg-green-600 px-4 py-3 flex gap-2 items-center text-white shadow-sm">
                                    <CheckCircle2 className="shrink-0 w-5 h-5" /><h3 className="font-bold text-sm">職長ダッシュボード</h3>
                                </div>
                                <div className="bg-green-50 px-4 py-2 border-b border-green-100 text-xs font-bold text-green-800 flex items-start gap-1">
                                    <span className="text-green-600 mt-0.5">※</span>
                                    <span>あなたは職長です。本日の作業終了後、各作業項目の<strong className="text-green-700 underline underline-offset-2 mx-1">進捗率</strong>を更新してください。</span>
                                </div>
                                <div className="p-4 bg-slate-50 flex flex-col gap-3">
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                                            <div className="text-[10px] font-bold text-slate-500 mb-1">全体進捗率</div>
                                            <div className="text-2xl font-black text-blue-600">{foremanSummary.overallProgress}%</div>
                                        </div>
                                        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                                            <div className="text-[10px] font-bold text-slate-500 mb-1">消化工数 / 全体目標</div>
                                            <div className="text-lg font-black text-slate-700">
                                                {foremanSummary.totalActual.toFixed(1)} <span className="text-xs text-slate-400 font-bold mx-0.5">/</span> {foremanSummary.totalTarget.toFixed(1)} <span className="text-xs text-slate-400">h</span>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                                        <div className="text-[10px] font-bold text-slate-500 mb-1">現場全体の予測粗利</div>
                                        {foremanSummary.predictedProfitLoss == null ? (
                                            <>
                                                <div className="text-2xl font-black text-slate-400">―</div>
                                                <div className="text-[10px] text-slate-500 mt-0.5 text-center">協力業者費を取得できないため表示できません</div>
                                            </>
                                        ) : (
                                            <div className={`text-2xl font-black ${foremanSummary.predictedProfitLoss >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                                ¥{Math.abs(foremanSummary.predictedProfitLoss).toLocaleString()}
                                                <span className="text-sm ml-1">{foremanSummary.predictedProfitLoss >= 0 ? '' : '赤字'}</span>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* 職長: 承認待ちの残業申請（現場管理者の分を除く）／現場管理者 1 番目: 管理者の承認待ちの残業申請 */}
                        {[
                            { key: 'foreman', show: isForeman, list: pendingApprovals, title: '承認待ちの時間外' },
                            { key: 'site_manager', show: true, list: pendingManagerApprovals, title: '承認待ちの時間外（現場管理者）' },
                        ].filter(g => g.show && g.list.length > 0).map(g => (
                            <div key={g.key} className="bg-white border border-amber-200 rounded-2xl shadow-sm overflow-hidden mb-2">
                                <div className="bg-amber-500 px-4 py-3 flex gap-2 items-center text-white shadow-sm">
                                    <Clock className="shrink-0 w-5 h-5" />
                                    <h3 className="font-bold text-sm">{g.title}（{g.list.length}件）</h3>
                                </div>
                                <div className="p-3 flex flex-col gap-2 bg-amber-50">
                                    {g.list.map(a => {
                                        const proj = projects.find(p => p.id === Number(a.project_id));
                                        return (
                                            <div key={a.id} className="bg-white border border-amber-200 rounded-xl p-3 flex items-center justify-between gap-3">
                                                <div className="min-w-0 flex-1">
                                                    <div className="text-xs font-bold text-slate-800 truncate">{a.worker_name}</div>
                                                    <div className="text-[11px] text-slate-500 font-medium truncate">
                                                        {a.date} ・ {proj?.name || '現場'}
                                                    </div>
                                                    <div className="text-xs font-black text-orange-600 mt-0.5">
                                                        {Number(a.requested_early_hours) > 0
                                                            ? `時間外 ${Number(a.requested_hours).toFixed(1)}H（うち早出 ${Number(a.requested_early_hours).toFixed(1)}H・残業 ${Math.max(0, Number(a.requested_hours) - Number(a.requested_early_hours)).toFixed(1)}H）`
                                                            : `残業 ${Number(a.requested_hours).toFixed(1)}H`}
                                                    </div>
                                                    {a.reason && (
                                                        <div className="text-[11px] text-slate-600 mt-1 bg-slate-50 rounded px-2 py-1 break-words">
                                                            {a.reason}
                                                        </div>
                                                    )}
                                                </div>
                                                <button
                                                    onClick={() => handleApproveOvertime(a.id)}
                                                    disabled={approvingId === a.id}
                                                    className="shrink-0 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-bold text-sm px-4 py-2 rounded-lg transition active:scale-95 flex items-center gap-1"
                                                >
                                                    {approvingId === a.id
                                                        ? <Loader2 className="w-4 h-4 animate-spin" />
                                                        : <CheckCircle2 className="w-4 h-4" />}
                                                    承認
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}

                        {/* 職長: 承認待ちの作業手当申請 */}
                        {isForeman && pendingAllowanceApprovals.length > 0 && (
                            <div className="bg-white border border-indigo-200 rounded-2xl shadow-sm overflow-hidden mb-2">
                                <div className="bg-indigo-500 px-4 py-3 flex gap-2 items-center text-white shadow-sm">
                                    <CheckCircle2 className="shrink-0 w-5 h-5" />
                                    <h3 className="font-bold text-sm">承認待ちの作業手当（{pendingAllowanceApprovals.length}件）</h3>
                                </div>
                                <div className="p-3 flex flex-col gap-2 bg-indigo-50">
                                    {pendingAllowanceApprovals.map(a => {
                                        const proj = projects.find(p => p.id === Number(a.project_id));
                                        return (
                                            <div key={a.id} className="bg-white border border-indigo-200 rounded-xl p-3 flex items-center justify-between gap-3">
                                                <div className="min-w-0 flex-1">
                                                    <div className="text-xs font-bold text-slate-800 truncate">{a.worker_name}</div>
                                                    <div className="text-[11px] text-slate-500 font-medium truncate">
                                                        {a.date} ・ {proj?.name || '現場'}
                                                    </div>
                                                    <div className="text-xs font-black text-indigo-600 mt-0.5 break-words">
                                                        作業手当: {(a.task_names || []).map(name => {
                                                            const hours = a.task_hours?.[name];
                                                            return hours != null ? `${name} ${hours.toFixed(1)}h` : name;
                                                        }).join('、')}
                                                    </div>
                                                </div>
                                                <button
                                                    onClick={() => handleApproveWorkAllowance(a.id)}
                                                    disabled={approvingAllowanceId === a.id}
                                                    className="shrink-0 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-bold text-sm px-4 py-2 rounded-lg transition active:scale-95 flex items-center gap-1"
                                                >
                                                    {approvingAllowanceId === a.id
                                                        ? <Loader2 className="w-4 h-4 animate-spin" />
                                                        : <CheckCircle2 className="w-4 h-4" />}
                                                    承認
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* ========== 会社出発時間（遠方の現場の早出。現場①のときだけ） ========== */}
                        {showDepartureField && (
                            <div className="bg-white rounded-2xl shadow-sm border border-sky-200 overflow-hidden">
                                <div className="bg-sky-50 px-4 py-3 border-b border-sky-100 flex items-center gap-2">
                                    <Clock size={16} className="text-sky-600" />
                                    <h3 className="font-bold text-sky-800 text-sm leading-snug">会社出発時間（早出の時のみ記入）</h3>
                                </div>
                                <div className="p-4 flex flex-col gap-2">
                                    <div className="flex items-center gap-2">
                                        <div className="flex-1">
                                            <QuarterTimeSelect value={departureInput} label="会社出発時間"
                                                onChange={(v) => { setDepartureInput(v || ''); setHasUnsavedChanges(true); }} />
                                        </div>
                                        {departureTarget && departureInput !== departureTarget && (
                                            <button
                                                type="button"
                                                onClick={() => { setDepartureInput(departureTarget); setHasUnsavedChanges(true); }}
                                                className="shrink-0 h-12 px-3 rounded-xl border-2 border-sky-200 bg-white text-sky-700 text-xs font-bold hover:bg-sky-50 transition"
                                            >
                                                {isDepartureTargetActual ? '出発時間を入れる' : '目安を入れる'}
                                            </button>
                                        )}
                                        {departureInput && (
                                            <button
                                                type="button"
                                                onClick={() => { setDepartureInput(''); setHasUnsavedChanges(true); }}
                                                aria-label="会社出発時間を消す"
                                                title="会社出発時間を消す"
                                                className="shrink-0 w-10 h-12 flex items-center justify-center rounded-xl text-slate-400 hover:text-red-500 hover:bg-red-50 transition"
                                            >
                                                <X size={16} />
                                            </button>
                                        )}
                                    </div>
                                    <p className="text-[11px] text-slate-500 font-medium">
                                        {departureTarget ? `${isDepartureTargetActual ? '出発時間' : '目安'} ${departureTarget}（会社出発）。` : ''}
                                        会社（集合場所）を出た時刻を入れます。
                                    </p>
                                    {departureInput && thisFirstStart && departureCalc.travelHours > 0 && (
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">移動 {departureCalc.travelHours.toFixed(1)}h</span>
                                            {departureCalc.earlyOkHours > 0 && <span className="text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">早出 {departureCalc.earlyOkHours.toFixed(1)}h</span>}
                                            {departureCalc.earlyUnapprovedHours > 0 && <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded">早出（要承認） {departureCalc.earlyUnapprovedHours.toFixed(1)}h</span>}
                                        </div>
                                    )}
                                    {isDepartureBeforeTarget && (
                                        <p className="text-xs font-bold text-orange-600 flex items-center gap-1">
                                            <AlertCircle size={14} className="shrink-0" /> {isDepartureTargetActual ? '決められた出発時間' : '目安'}より早い出発です。{departureTarget}より前の分は職長の承認が必要です。
                                        </p>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* ========== 作業項目カード ========== */}
                        {tasksWithCalculation.map((t) => {
                            const isDragging = draggingTaskId === String(t.id);
                            const isDragOver = dragOverTaskId === String(t.id);
                            return (
                            <div
                                key={t.id}
                                data-task-tile-id={String(t.id)}
                                className={`bg-white rounded-2xl shadow-sm border overflow-hidden transition-shadow ${
                                    isDragging
                                        ? 'border-emerald-400 shadow-lg opacity-70 scale-[0.99]'
                                        : isDragOver
                                            ? 'border-emerald-400 ring-2 ring-emerald-200'
                                            : 'border-slate-200'
                                }`}
                            >
                                <div className="bg-slate-50 p-4 border-b border-slate-100 flex justify-between items-center">
                                    <h3
                                        role="button"
                                        tabIndex={0}
                                        aria-label={`${t.name}：長押しでドラッグして並び替え`}
                                        title="長押ししてドラッグすると並び替えできます"
                                        onPointerDown={(e) => handleTaskHandlePointerDown(e, t.id)}
                                        onContextMenu={(e) => e.preventDefault()}
                                        className="font-bold text-slate-800 leading-snug flex items-center gap-1.5 select-none cursor-grab active:cursor-grabbing flex-1 min-w-0"
                                        style={{ touchAction: 'none' }}
                                    >
                                        <GripVertical size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
                                        <span className="min-w-0">{t.name}</span>
                                    </h3>
                                    {t.has_any_input && (
                                        <span className="text-sm font-black text-emerald-600 shrink-0 ml-2">{t.total_hours.toFixed(1)}h</span>
                                    )}
                                </div>
                                <div className="p-4 flex flex-col gap-3">
                                    {/* 時間帯リスト */}
                                    <label className="block text-xs font-bold text-slate-400 flex items-center gap-1">
                                        <Clock size={12} /> 作業時間
                                    </label>

                                    {t.time_slots.map((slot, slotIdx) => {
                                        const sc = t.slotCalcs[slotIdx];
                                        return (
                                            <div key={slot.slot_id} className="flex flex-col gap-1">
                                                <div className="flex items-center gap-2">
                                                    <div className="flex-1">
                                                        {slotIdx === 0 && <label className="block text-[10px] font-bold text-slate-400 mb-1">開始</label>}
                                                        <QuarterTimeSelect value={slot.start_time} label="開始時刻"
                                                            onChange={(v) => updateSlotField(t.id, slot.slot_id, 'start_time', v)} />
                                                    </div>
                                                    <span className={`text-slate-400 font-black text-lg ${slotIdx === 0 ? 'mt-5' : ''}`}>〜</span>
                                                    <div className="flex-1">
                                                        {slotIdx === 0 && <label className="block text-[10px] font-bold text-slate-400 mb-1">終了</label>}
                                                        <QuarterTimeSelect value={slot.end_time} label="終了時刻"
                                                            onChange={(v) => updateSlotField(t.id, slot.slot_id, 'end_time', v)} />
                                                    </div>
                                                    <div className={`flex flex-col justify-center ${slotIdx === 0 ? 'mt-5' : ''}`}>
                                                        <label className="flex items-center gap-1 bg-white border-2 border-slate-200 px-2 h-12 rounded-xl cursor-pointer hover:bg-slate-50 transition">
                                                            <input type="checkbox" checked={slot.is_overnight || false} onChange={(e) => updateSlotField(t.id, slot.slot_id, 'is_overnight', e.target.checked)} className="w-4 h-4 text-blue-600 cursor-pointer" />
                                                            <span className="text-[10px] font-bold text-slate-500 whitespace-nowrap leading-none">翌日</span>
                                                        </label>
                                                    </div>
                                                    {/* 削除ボタン（スロットが2つ以上の場合のみ） */}
                                                    {t.time_slots.length > 1 && (
                                                        <button onClick={() => removeTimeSlot(t.id, slot.slot_id, slot.record_id)}
                                                            aria-label="この時間帯を削除" title="この時間帯を削除"
                                                            className={`w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition shrink-0 ${slotIdx === 0 ? 'mt-5' : ''}`}>
                                                            <X size={16} />
                                                        </button>
                                                    )}
                                                </div>
                                                {/* このスロットの計算結果バッジ */}
                                                {sc.has_input && (
                                                    <div className="flex items-center gap-1.5 ml-1 flex-wrap">
                                                        <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">実働 {sc.netWorkHours.toFixed(1)}h</span>
                                                        {sc.earlyOvertimeHours > 0 && <span className="text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">早出 {sc.earlyOvertimeHours.toFixed(1)}h</span>}
                                                        {sc.earlyUnapprovedHours > 0 && <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded">早出（要承認） {sc.earlyUnapprovedHours.toFixed(1)}h</span>}
                                                        {sc.lateOvertimeHours - (sc.earlyUnapprovedHours || 0) > 0.001 && <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded">残業 {(sc.lateOvertimeHours - (sc.earlyUnapprovedHours || 0)).toFixed(1)}h</span>}
                                                        {sc.breakMinutes > 0 && <span className="text-[10px] font-bold text-slate-400 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">休憩{sc.breakMinutes}分控除</span>}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}

                                    {/* 時間帯追加ボタン */}
                                    <button onClick={() => addTimeSlot(t.id)}
                                        className="w-full border-2 border-dashed border-blue-200 text-blue-500 hover:bg-blue-50 hover:border-blue-400 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition">
                                        <PlusCircle size={14} /> 時間帯を追加
                                    </button>

                                    {/* 合計表示（複数スロットの場合） */}
                                    {t.has_any_input && t.time_slots.length > 1 && (
                                        <div className="flex items-center gap-2 flex-wrap bg-emerald-50 border border-emerald-200 p-2 rounded-lg">
                                            <span className="text-xs font-bold text-emerald-700">合計: {t.total_hours.toFixed(1)}h</span>
                                            {t.total_overtime > 0 && (
                                                <span className="text-xs font-bold text-orange-600">
                                                    （うち{[
                                                        t.total_early > 0 ? `早出 ${t.total_early.toFixed(1)}h` : null,
                                                        t.total_early_unapproved > 0 ? `早出（要承認） ${t.total_early_unapproved.toFixed(1)}h` : null,
                                                        t.total_late - t.total_early_unapproved > 0.001 ? `残業 ${(t.total_late - t.total_early_unapproved).toFixed(1)}h` : null,
                                                    ].filter(Boolean).join('・')}）
                                                </span>
                                            )}
                                        </div>
                                    )}

                                    {/* 作業手当 */}
                                    {t.has_any_input && (
                                        <label className={`flex items-center gap-2 p-3 rounded-lg border-2 cursor-pointer transition select-none ${t.work_allowance ? 'bg-amber-50 border-amber-300' : 'bg-slate-50 border-slate-200 hover:bg-slate-100'}`}>
                                            <input type="checkbox" checked={t.work_allowance || false}
                                                onChange={(e) => updateTaskField(t.id, 'work_allowance', e.target.checked)}
                                                className="w-5 h-5 text-amber-500 accent-amber-500 cursor-pointer" />
                                            <span className={`text-sm font-bold ${t.work_allowance ? 'text-amber-700' : 'text-slate-500'}`}>作業手当の対象</span>
                                        </label>
                                    )}

                                    {/* メモ */}
                                    {t.has_any_input && (
                                        <input type="text" placeholder="メモ（任意）" value={t.today_note || ''}
                                            onChange={(e) => updateTaskField(t.id, 'today_note', e.target.value)}
                                            className="w-full bg-slate-50 border border-slate-200 p-3 rounded-lg text-sm outline-none focus:border-blue-400" />
                                    )}

                                    {/* 職長のみ進捗 */}
                                    {isForeman && (
                                        <div className="mt-2 pt-4 border-t border-slate-100">
                                            <div className="flex justify-between items-center mb-2">
                                                <label className="text-xs font-bold text-green-700">現在の進捗率</label>
                                                <span className="font-black text-green-700">{t.progress_percentage}%</span>
                                            </div>
                                            <input type="range" min="0" max="100" step="5" value={t.progress_percentage || 0}
                                                onChange={(e) => updateTaskField(t.id, 'progress_percentage', Number(e.target.value))}
                                                className="w-full h-3 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-green-600" />
                                        </div>
                                    )}
                                </div>
                            </div>
                            );
                        })}

                        {/* 新規作業項目追加 */}
                        <button onClick={handleAddNewTask}
                            className="bg-white border-2 border-dashed border-slate-300 text-slate-500 hover:text-blue-600 hover:border-blue-400 hover:bg-blue-50 py-4 rounded-xl font-bold flex items-center justify-center gap-2 transition">
                            <PlusCircle size={20} /> 新しい作業項目を追加
                        </button>

                        {/* 残業理由（残業がある場合のみ・任意） */}
                        {totalInputOvertimeHours > 0 && (
                            <div className="bg-white rounded-2xl shadow-sm border border-orange-200 overflow-hidden mt-2">
                                <div className="bg-orange-50 px-4 py-3 border-b border-orange-100 flex items-center gap-2">
                                    <Clock size={16} className="text-orange-500" />
                                    <h3 className="font-bold text-orange-800 text-sm leading-snug">
                                        承認が必要な時間外 {totalInputOvertimeHours.toFixed(1)}H の理由（任意）
                                    </h3>
                                    <span className="ml-auto text-[10px] font-bold text-orange-600 shrink-0">{totalInputEarlyUnapprovedHours > 0 ? `うち早出 ${totalInputEarlyUnapprovedHours.toFixed(1)}H。` : ''}承認が必要（条件内の早出は不要）</span>
                                </div>
                                <div className="p-4">
                                    <textarea
                                        value={overtimeReason}
                                        onChange={(e) => { setOvertimeReason(e.target.value); setHasUnsavedChanges(true); }}
                                        rows={2}
                                        placeholder="例）天候による作業遅れの挽回、緊急対応 など"
                                        className="w-full bg-slate-50 border border-slate-200 p-3 rounded-lg text-sm outline-none focus:border-orange-400 resize-none"
                                    />
                                    <p className="text-xs font-bold text-slate-600 mt-1.5">
                                        承認者：{overtimeApproverLabel}
                                    </p>
                                    <p className="text-[11px] text-slate-400 font-medium mt-0.5">
                                        {overtimeApprover.kind === 'self'
                                            ? '送信すると承認待ちになります。承認待ちの一覧から自分で承認してください。'
                                            : '送信すると承認者へ承認申請されます。'}
                                    </p>
                                </div>
                            </div>
                        )}

                        {/* 協力業者 (職長のみ) */}
                        {isForeman && (
                            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden mt-2 mb-20">
                                <div className="bg-blue-50 p-4 border-b border-blue-100 flex justify-between items-center">
                                    <h3 className="font-bold text-blue-800 leading-snug">協力業者 (常用)</h3>
                                    <button onClick={addSubcontractor} className="bg-blue-600 text-white text-xs px-3 py-1.5 rounded-lg font-bold shadow-sm hover:bg-blue-700 transition">+ 追加</button>
                                </div>
                                <div className="p-4 flex flex-col gap-3">
                                    {subcontractors.length === 0 ? (
                                        <div className="text-center py-4 text-slate-400 text-sm font-bold border-2 border-dashed border-slate-100 rounded-xl">追加ボタンから業者を入力してください</div>
                                    ) : subcontractors.map(s => (
                                        <div key={s.id} className="flex gap-2 items-center bg-slate-50 p-2 rounded-xl border border-slate-100">
                                            {subcontractorDirectory.length > 0 ? (
                                                <select value={s.company_name || ''} aria-label="会社名" onChange={(e) => updateSubcontractor(s.id, 'company_name', e.target.value)}
                                                    className="flex-1 min-w-0 bg-white border border-slate-200 p-2 rounded-lg text-sm font-bold outline-none focus:border-blue-400">
                                                    <option value="">会社を選択</option>
                                                    {/* 登録外の名前（過去に手入力した記録）は、そのまま選べるように残す */}
                                                    {s.company_name && !subcontractorDirectory.some(d => d.name === s.company_name) && (
                                                        <option value={s.company_name}>{s.company_name}</option>
                                                    )}
                                                    {subcontractorDirectory.map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
                                                </select>
                                            ) : (
                                                <input type="text" placeholder="会社名" value={s.company_name || ''} onChange={(e) => updateSubcontractor(s.id, 'company_name', e.target.value)}
                                                    className="flex-1 min-w-0 bg-white border border-slate-200 p-2 rounded-lg text-sm font-bold outline-none focus:border-blue-400" />
                                            )}
                                            <div className="flex items-center gap-1 shrink-0">
                                                <input type="number" min="0.1" step="0.1" value={s.worker_count || ''} onChange={(e) => updateSubcontractor(s.id, 'worker_count', Number(e.target.value))}
                                                    className="w-16 bg-white border border-slate-200 p-2 rounded-lg text-sm text-center font-bold outline-none focus:border-blue-400" />
                                                <span className="text-xs font-bold text-slate-500">人</span>
                                            </div>
                                            <button onClick={() => removeSubcontractor(s.id)} aria-label="協力業者を削除" title="協力業者を削除" className="w-8 h-8 flex items-center justify-center shrink-0 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition"><Trash2 size={16} /></button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </main>

            {/* 送信フッター */}
            {selectedProjectId && tasks.length > 0 && (
                <div className="fixed bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-slate-100 via-slate-100/90 to-transparent pointer-events-none z-40">
                    <div className="max-w-lg mx-auto flex flex-col gap-2 pointer-events-auto">
                        {saveMessage && <div className="bg-green-600 text-white text-sm font-bold p-3 rounded-xl text-center shadow-lg">{saveMessage}</div>}
                        <button onClick={handleSubmit} disabled={isSaving}
                            className="w-full bg-blue-600 text-white py-4 rounded-xl shadow-xl shadow-blue-600/20 active:bg-blue-700 transition flex flex-col justify-center items-center gap-1 disabled:opacity-70">
                            <div className="flex items-center gap-2 font-black text-lg">
                                {isSaving ? <Loader2 className="animate-spin" /> : <Save />} 実績を送信
                            </div>
                            <div className="text-blue-200 text-sm font-bold flex items-center gap-1 flex-wrap justify-center">
                                この現場: <span className="text-white text-lg">{totalInputHours.toFixed(1)}</span> h
                                <span className="text-blue-300 mx-0.5">({currentSiteNinku}人工)</span>
                                {otherProjectsHours > 0 && (
                                    <><span className="mx-1 text-blue-300">│</span>本日合計: <span className="text-yellow-300 text-lg">{totalDailyHours.toFixed(1)}</span> h</>
                                )}
                            </div>
                        </button>
                    </div>
                </div>
            )}

            {/* 配置表（全画面・閲覧専用） */}
            {showPasswordChange && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-start sm:items-center justify-center p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label="パスワード変更">
                    <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-4 relative">
                        <button
                            onClick={() => setShowPasswordChange(false)}
                            aria-label="閉じる"
                            title="閉じる"
                            className="absolute top-2 right-2 p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                        >
                            <X size={18} />
                        </button>
                        <OwnPasswordChange />
                    </div>
                </div>
            )}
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
