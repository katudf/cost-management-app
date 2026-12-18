import React, { useState, useMemo, useEffect, useCallback, useRef, Suspense } from 'react';
import { useSupabaseData } from './hooks/useSupabaseData';
import { fetchDeparturesByProjects } from './hooks/useWorkerDepartures';
import { useProjects } from './hooks/useProjects';
import { useWorkers } from './hooks/useWorkers';
import { useSubcontractors } from './hooks/useSubcontractors';
import { useDashboardStats } from './hooks/useDashboardStats';

import { useToast } from './components/Toast';
import { useConfirm } from './components/ConfirmProvider';
import { useAuth } from './hooks/useAuth';
import { usePasswordChangeLogUnread } from './hooks/usePasswordChangeLogs';
import LoginScreen from './components/auth/LoginScreen';
import ResetPasswordScreen from './components/auth/ResetPasswordScreen';
import NoPermissionScreen from './components/auth/NoPermissionScreen';
import HomeLanding from './components/HomeLanding';
import { collectCertExpiryAlerts, summarizeCertExpiryAlerts, CERT_EXPIRY_WARNING_DAYS } from './utils/certificationExpiry';
import { useJapanToday } from './hooks/useJapanToday';
import logoUrl from './img/kimura-logo.svg';
import { Clipboard, BarChart3, Settings, Home, TrendingDown, TrendingUp, DollarSign, FolderGit2, PlusCircle, Loader2, User, Users, FileText, Calendar, Search, GripVertical, LogOut, Bell, Clock, Database, Upload, HelpCircle, Building2, CalendarCheck } from 'lucide-react';
import { buildWeekDays, buildWeekPrefix, fetchWeeklyReportData, getBreakSettingsWarning } from './hooks/useWeeklyReportData';
import { DEFAULT_MASTER_DATA, PROJECT_STATUS, PROJECT_STATUS_LIST, PROJECT_STATUS_COLOR, ITEM_TYPE, DASHBOARD_VIEW_MODE, DASHBOARD_VIEW_MODE_LIST, isSystemAdminRole, isAdminRole, canUseAdminApp } from './utils/constants';
import { calculateAge, mondayStrOf } from './utils/dateUtils';
import { formatProfitLoss } from './utils/projectUtils';
import { buildEstimateActionItems, estimateActionLabel } from './utils/estimateActionItems';

// 見積の要対応を1件ずつ並べる上限（超えた分は見積一覧へ）
const ESTIMATE_ACTION_SHOW_MAX = 3;
// Excel 出力（xlsx-js-style）・見積エディタ（@react-pdf/renderer）は重いので、使うときに読み込む（docs/roadmap.md P1-1）
import { loadChunk, lazyWithReload } from './utils/chunkLoad';
const loadExcelExport = () => loadChunk(() => import('./utils/excelExportUtils'));
import { generateWorkerReportPDF, generateMultipleWorkersReportPDF } from './utils/pdfExportUtils';
import { fetchCompanyHolidays } from './hooks/useCompanyHolidays';
import WorkerEditModal from './components/WorkerEditModal';
import ExportReportModal from './components/ExportReportModal';
import DashboardTab from './components/tabs/DashboardTab';
import DashboardViewSwitcher from './components/dashboard/DashboardViewSwitcher';
import ProjectListView from './components/dashboard/ProjectListView';
import ProjectCompactView from './components/dashboard/ProjectCompactView';
import InputTab from './components/tabs/InputTab';
import PaidLeaveTab from './components/tabs/PaidLeaveTab';
import EmployeesSection, { EMPLOYEES_SUB_TAB, EMPLOYEES_SUB_TAB_KEYS } from './components/tabs/EmployeesSection';
import MyLeaveDialog from './components/paidLeave/MyLeaveDialog';
import LeaveFeedPanel from './components/home/LeaveFeedPanel';
import { isLeaveUnrestrictedRole } from './utils/leaveScreenUtils';
import { usePaidLeaveAlerts, useLeaveNotices } from './hooks/usePaidLeave';
import { collectObligationAlerts } from './utils/paidLeaveUtils';
import MasterTab from './components/tabs/MasterTab';
// 開いたときだけ読み込むタブ（docs/roadmap.md P1-1）。ホーム・工事詳細のタブは最初から読み込む
const WorkersTab = lazyWithReload(() => import('./components/tabs/WorkersTab'));
const SubcontractorsTab = lazyWithReload(() => import('./components/tabs/SubcontractorsTab'));
const DailyReportTab = lazyWithReload(() => import('./components/tabs/DailyReportTab'));
const SystemSettingsTab = lazyWithReload(() => import('./components/tabs/SystemSettingsTab'));
const DatabaseTab = lazyWithReload(() => import('./components/tabs/DatabaseTab'));
const AssignmentChartTab = lazyWithReload(() => import('./components/tabs/AssignmentChartTab'));
const EstimateList = lazyWithReload(() => import('./EstimateList'));
const EstimateEditor = lazyWithReload(() => import('./estimate-editor/EstimateEditor'));
import { fetchEstimates, createCustomer } from './supabaseEstimates';
import ProjectExcelImportModal from './components/ProjectExcelImportModal';
import CustomerResolveModal from './components/estimate/CustomerResolveModal';
import HelpPanel from './components/HelpPanel';

const ImportExcelButton = ({ onClick, className, iconSize = 18 }) => (
    <button onClick={onClick} aria-label="エクセルから取り込み" title="エクセルから取り込み" className={className}>
        <Upload size={iconSize} />
        エクセルから取り込み
    </button>
);

/** ?tab= で直接開けるタブ（有給は従業員タブの中。?tab=paid_leave は ?tab=workers&sub=paid_leave と同じ） */
const ADMIN_TAB_KEYS = ['dashboard', 'assignment', 'daily_report', 'estimate', 'workers', 'subcontractors', 'paint_db', 'settings'];
const ADMIN_TAB_ALIASES = { paid_leave: { tab: 'workers', sub: EMPLOYEES_SUB_TAB.PAID_LEAVE } };

const App = () => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const { isAuthenticated, isLoading: isAuthLoading, currentStaff, currentWorker, signOut, isPasswordRecovery } = useAuth();
    // 作業員・閲覧者のアカウント（同一オリジンでセッション共有）で管理者画面に入れないようにする
    const hasAdminAccess = isAuthenticated && canUseAdminApp(currentStaff?.role);
    // URL に ?tab=estimate などがあれば、トップページを飛ばしてそのタブを開く（LINE WORKS 通知のリンク用）
    const [initialTab] = useState(() => {
        const tab = new URLSearchParams(window.location.search).get('tab');
        if (ADMIN_TAB_ALIASES[tab]) return ADMIN_TAB_ALIASES[tab].tab;
        return ADMIN_TAB_KEYS.includes(tab) ? tab : null;
    });
    // 従業員タブの中のタブ（名簿・有給）。?tab=workers&sub=paid_leave・?tab=paid_leave から有給を開く
    const [workersSubTab, setWorkersSubTab] = useState(() => {
        const params = new URLSearchParams(window.location.search);
        const sub = ADMIN_TAB_ALIASES[params.get('tab')]?.sub ?? params.get('sub');
        return initialTab === 'workers' && EMPLOYEES_SUB_TAB_KEYS.includes(sub) ? sub : EMPLOYEES_SUB_TAB.LIST;
    });
    // トップ画面の「お知らせ」から有給タブの「申請」を開く（有給タブが受け取ったら戻す。§15 T5）
    const [openPaidLeaveRequests, setOpenPaidLeaveRequests] = useState(false);
    const [activeTab, setActiveTab] = useState(initialTab ?? 'dashboard');
    // ログイン直後はトップページ（タイル画面）を表示し、タイル選択で各タブへ入る。
    // ヘッダーのロゴ／システム名クリックでトップページへ戻る。
    const [showHome, setShowHome] = useState(initialTab === null);
    // 設定タブを開くときに最初に出す中のタブ（資格の期限アラート・?tab=settings&sub=certs から）。設定タブを離れたら戻す
    const [settingsSubTab, setSettingsSubTab] = useState(() =>
        initialTab === 'settings' ? new URLSearchParams(window.location.search).get('sub') : null);
    useEffect(() => {
        if (activeTab !== 'settings') setSettingsSubTab(null);
    }, [activeTab]);
    const [isHelpOpen, setIsHelpOpen] = useState(false);
    const [showMyPaidLeave, setShowMyPaidLeave] = useState(false);
    const closeHelp = useCallback(() => setIsHelpOpen(false), []);
    const [estimateEditId, setEstimateEditId] = useState(undefined);
    // undefined = 一覧表示
    // null      = 新規作成フォーム
    // number    = 編集フォーム（IDを指定）

    // 見積承認依頼バッジ用: 全見積を保持し、承認者/申請者それぞれの承認待ち件数を算出する
    const [estimatesForBadge, setEstimatesForBadge] = useState([]);
    const refreshEstimatesForBadge = useCallback(() => {
        fetchEstimates().then(setEstimatesForBadge).catch(err => {
            console.error('見積バッジ用データの取得に失敗しました:', err);
        });
    }, []);
    useEffect(() => {
        if (!currentStaff?.id) return;
        refreshEstimatesForBadge();
    }, [currentStaff?.id, activeTab, estimateEditId, refreshEstimatesForBadge]);

    // 自分が動く件（自分宛ての承認依頼・自分の見積の差し戻し）だけを赤バッジに数える（docs/roadmap.md P1-5）。
    // 自分が出して承認を待っている件は相手の番なので、バッジには数えず案内だけ出す
    const estimateActions = useMemo(
        () => buildEstimateActionItems(estimatesForBadge, currentStaff?.id),
        [estimatesForBadge, currentStaff?.id]
    );
    const myEstimateActionCount = estimateActions.mine.length;
    const pendingRequestCount = estimateActions.waiting.length;
    // 案内から見積を直接開く。別の見積を編集中なら確かめてから切り替え、エディタを作り直す（key を変える）
    const [estimateEditorKey, setEstimateEditorKey] = useState(0);
    const openEstimate = async (id) => {
        // いま開いている見積と同じなら何もしない（作り直すと保存していない編集が消える）
        if (activeTab === 'estimate' && estimateEditId === id) return;
        const editingOther = activeTab === 'estimate' && estimateEditId !== undefined && estimateEditId !== id;
        if (editingOther) {
            const ok = await confirm({
                title: '見積を切り替えますか',
                message: '編集中の見積で保存していない変更は失われます。',
                confirmText: '切り替える',
            });
            if (!ok) return;
        }
        setActiveTab('estimate');
        setEstimateEditId(id);
        setEstimateEditorKey(k => k + 1);
    };

    // パスワード変更履歴の未読件数（システム管理者のみ。設定タブのバッジ用）
    const { unreadCount: unreadPasswordLogCount, refreshUnread: refreshPasswordLogUnread } =
        usePasswordChangeLogUnread(isSystemAdminRole(currentStaff?.role));


    const [activeProjectId, setActiveProjectId] = useState(null);
    const [dashboardPages, setDashboardPages] = useState(
        () => Object.fromEntries(PROJECT_STATUS_LIST.map(s => [s, 1]))
    );

    const [dashboardSubTab, setDashboardSubTab] = useState('all'); // 'all', 'estimate', 'completed'

    // 工事一覧の表示モード（カンバン/リスト/コンパクト）。localStorage に保存して次回起動時も維持する
    const [dashboardViewMode, setDashboardViewMode] = useState(() => {
        const saved = localStorage.getItem('cost-app-dashboardViewMode');
        return DASHBOARD_VIEW_MODE_LIST.includes(saved) ? saved : DASHBOARD_VIEW_MODE.KANBAN;
    });
    const handleViewModeChange = (mode) => {
        setDashboardViewMode(mode);
        localStorage.setItem('cost-app-dashboardViewMode', mode);
    };

    const [draggedProjectId, setDraggedProjectId] = useState(null);
    const [isDragOverTab, setIsDragOverTab] = useState({ all: false, estimate: false, completed: false });

    const handleTabDrop = async (targetSubTab) => {
        setIsDragOverTab({ all: false, estimate: false, completed: false });
        if (!draggedProjectId) return;

        const proj = projects.find(p => p.id === draggedProjectId);
        if (!proj) return;

        let newStatus = proj.status;
        let showOnHome = proj.show_on_home;

        if (targetSubTab === 'all') {
            showOnHome = true;
        } else if (targetSubTab === 'estimate') {
            newStatus = PROJECT_STATUS.ESTIMATE;
            showOnHome = false;
        } else if (targetSubTab === 'completed') {
            newStatus = PROJECT_STATUS.COMPLETED;
            showOnHome = false;
        }

        try {
            await projectOps.updateProjectVisibilityAndStatus(draggedProjectId, newStatus, showOnHome);
            showToast(`「${proj.siteName || '無題'}」を移動しました。`, 'success');
        } catch (error) {
            console.error('Drop update error:', error);
            showToast('プロジェクトの移動に失敗しました。', 'error');
        } finally {
            setDraggedProjectId(null);
        }
    };

    const [dragOverProjectId, setDragOverProjectId] = useState(null);
    const [dragOverPosition, setDragOverPosition] = useState('before'); // 'before' or 'after'

    const handleDragStart = (e, id) => {
        setDraggedProjectId(id);
    };

    const handleDragOverCard = (e, id) => {
        e.preventDefault();
        if (draggedProjectId === id) return;

        const rect = e.currentTarget.getBoundingClientRect();
        const relativeY = e.clientY - rect.top;
        const threshold = rect.height / 2;

        if (relativeY > threshold) {
            setDragOverPosition('after');
        } else {
            setDragOverPosition('before');
        }
        setDragOverProjectId(id);
    };

    const handleDragEnd = () => {
        setDraggedProjectId(null);
        setDragOverProjectId(null);
        setDragOverPosition('before');
        setIsDragOverTab({ all: false, estimate: false, completed: false });
    };

    const handleCardDrop = async (e, targetStatus, targetProjectId) => {
        e.preventDefault();
        e.stopPropagation();
        const position = dragOverPosition; // キャプチャ
        setDragOverProjectId(null);
        if (!draggedProjectId || draggedProjectId === targetProjectId) return;

        try {
            await projectOps.reorderAndMoveProjects(draggedProjectId, targetStatus, targetProjectId, position);
            showToast('プロジェクトの順序/ステータスを更新しました。', 'success');
        } catch (error) {
            console.error('Card drop error:', error);
            showToast('移動に失敗しました: ' + (error?.message || '不明なエラー'), 'error');
        } finally {
            setDraggedProjectId(null);
        }
    };

    const handleColumnDrop = async (e, targetStatus) => {
        e.preventDefault();
        if (!draggedProjectId) return;

        // ドロップ先カラムの表示中プロジェクトを取得
        const rawProjects = groupedProjects[targetStatus] || [];
        let columnProjects = [];
        if (dashboardSubTab === 'all') {
            if (targetStatus === PROJECT_STATUS.ESTIMATE || targetStatus === PROJECT_STATUS.COMPLETED) {
                columnProjects = rawProjects.filter(p => p.show_on_home !== false);
            } else {
                columnProjects = rawProjects;
            }
        } else if (dashboardSubTab === 'estimate') {
            columnProjects = rawProjects.filter(p => p.show_on_home === false);
        } else if (dashboardSubTab === 'completed') {
            columnProjects = rawProjects.filter(p => p.show_on_home === false);
        }

        // ページネーションを考慮する
        const ITEMS_PER_PAGE = 10;
        const totalPages = Math.max(1, Math.ceil(columnProjects.length / ITEMS_PER_PAGE));
        const currentPage = dashboardPages[targetStatus] || 1;
        const validPage = Math.min(Math.max(1, currentPage), totalPages);
        const startIndex = (validPage - 1) * ITEMS_PER_PAGE;
        const visibleProjects = columnProjects.slice(startIndex, startIndex + ITEMS_PER_PAGE);

        // 最後のプロジェクトがある場合、その直後に挿入する
        let targetProjectId = null;
        let position = 'after';

        if (visibleProjects.length > 0) {
            const lastProject = visibleProjects[visibleProjects.length - 1];
            // ドラッグ中のプロジェクト自体が末尾にいる場合は、その一つ前をターゲットにする
            if (lastProject.id === draggedProjectId) {
                if (visibleProjects.length > 1) {
                    targetProjectId = visibleProjects[visibleProjects.length - 2].id;
                } else {
                    targetProjectId = null;
                }
            } else {
                targetProjectId = lastProject.id;
            }
        }

        try {
            await projectOps.reorderAndMoveProjects(draggedProjectId, targetStatus, targetProjectId, position);
            showToast('プロジェクトの順序/ステータスを更新しました。', 'success');
        } catch (error) {
            console.error('Column drop error:', error);
            showToast('移動に失敗しました: ' + (error?.message || '不明なエラー'), 'error');
        } finally {
            setDraggedProjectId(null);
        }
    };

    // タッチ端末向け：ドラッグせずにステータス（カラム）を変更する代替手段
    const handleStatusSelect = async (projectId, newStatus) => {
        const proj = projects.find(p => p.id === projectId);
        if (!proj || proj.status === newStatus) return;
        try {
            await projectOps.reorderAndMoveProjects(projectId, newStatus, null, 'after');
            showToast(`「${proj.siteName || '無題の現場'}」を${newStatus}に移動しました。`, 'success');
        } catch (error) {
            console.error('Status select error:', error);
            showToast('ステータスの変更に失敗しました: ' + (error?.message || '不明なエラー'), 'error');
        }
    };

    // 今週の月曜日（ローカル日付）。toISOString() は UTC なので、日本時間の朝 9 時前に開くと前日（日曜）になっていた
    const [exportWeekStart, setExportWeekStart] = useState(() => mondayStrOf(new Date()));

    const { projects, setProjects, workers, setWorkers, refreshWorkers, customers, setCustomers, hourlyWage, setHourlyWage, isGeminiEnabled, setIsGeminiEnabled, isLoading, setIsLoading, fetchAllData, fetchProjectDetails } = useSupabaseData(showToast);

    const workerOps = useWorkers({ workers, setWorkers, showToast });
    const projectOps = useProjects({ projects, setProjects, activeProjectId, setActiveProjectId, showToast, workers, setActiveTab });
    const subcontractorOps = useSubcontractors({
        setProjects, showToast, onWorkersChanged: refreshWorkers,
        enabled: !isAuthLoading && hasAdminAccess,
    });
    // 下請け会社の配置行（Workers.subcontractor_id あり）は、配置表・工程表だけが使う。
    // 職長の選択・日報・名簿・LINE WORKS などの社員向けの一覧には出さない（docs/specs/subcontractors.md §11.5）
    const employeeWorkers = useMemo(() => workers.filter(w => !w.subcontractor_id), [workers]);
    // 期限切れ・期限が近い資格の件数（トップページのアラート。docs/roadmap.md P1-9）
    // items は通知の中身（どの作業員のどの資格か）を出すための一覧。
    // 残り日数は日付で変わるので、画面を開いたまま日をまたいだら計算し直す（japanToday を依存に入れる）
    const japanToday = useJapanToday();
    const certAlert = useMemo(() => {
        const items = collectCertExpiryAlerts(employeeWorkers);
        return { ...summarizeCertExpiryAlerts(items), items };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- japanToday は日付が変わったら計算し直すための依存
    }, [employeeWorkers, japanToday]);
    // 有給の知らせ（docs/specs/paid-leave.md §4.5）: 自分が決める承認待ち・承認者なしの承認待ち・年 5 日に届かない人
    const paidLeaveAlerts = usePaidLeaveAlerts({ enabled: hasAdminAccess, includeObligations: true });
    // 「自分の休み」に付ける目印（承認のお願い・承認の結果。§14）
    const leaveNotices = useLeaveNotices({ enabled: hasAdminAccess });
    const reloadLeaveNotices = leaveNotices.reload;
    const markLeaveNoticesSeen = leaveNotices.markSeen;
    const openMyPaidLeave = useCallback(() => {
        markLeaveNoticesSeen();
        setShowMyPaidLeave(true);
    }, [markLeaveNoticesSeen]);
    // トップ画面からタブへ移る。subTab は設定・従業員の中のタブ。paidLeaveRequests で有給タブの「申請」を開く
    const navigateFromHome = (key, options) => {
        setActiveTab(key);
        if (key === 'estimate') setEstimateEditId(undefined);
        if (key === 'settings') setSettingsSubTab(options?.subTab ?? null);
        if (key === 'workers') {
            setWorkersSubTab(options?.subTab ?? EMPLOYEES_SUB_TAB.LIST);
            setOpenPaidLeaveRequests(!!options?.paidLeaveRequests);
        }
        setShowHome(false);
    };
    const paidLeaveAlert = useMemo(() => {
        const names = new Map(employeeWorkers.map(w => [w.id, w.name]));
        return {
            mine: paidLeaveAlerts.queue.filter(q => !q.proxy).length,
            proxy: paidLeaveAlerts.queue.filter(q => q.proxy).length,
            obligations: collectObligationAlerts(paidLeaveAlerts.obligations, japanToday, paidLeaveAlerts.alertMonths, names),
            alertMonths: paidLeaveAlerts.alertMonths,
        };
    }, [paidLeaveAlerts.queue, paidLeaveAlerts.obligations, paidLeaveAlerts.alertMonths, employeeWorkers, japanToday]);
    const reloadPaidLeaveAlerts = paidLeaveAlerts.reload;
    const closeMyPaidLeave = useCallback(() => {
        setShowMyPaidLeave(false);
        reloadPaidLeaveAlerts();
        reloadLeaveNotices();
    }, [reloadPaidLeaveAlerts, reloadLeaveNotices]);

    const dashboardStats = useDashboardStats({ projects, activeProject: projectOps.activeProject, hourlyWage });

    // 工事基本設定の顧客コンボからの新規顧客登録（登録後の選択は呼び出し側で行う）
    const handleCreateCustomer = useCallback(async (name) => {
        const trimmed = (name || '').trim();
        if (!trimmed) return null;
        try {
            const created = await createCustomer(trimmed);
            setCustomers(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name, 'ja')));
            showToast('新規顧客を登録しました', 'success');
            return created;
        } catch (e) {
            showToast('顧客の登録に失敗しました: ' + e.message, 'error');
            return null;
        }
    }, [setCustomers, showToast]);

    // ---- Excelから現場を取り込み（見積=下書き / 現場=予定） ----
    const importFileRef = useRef(null);
    const [pendingImport, setPendingImport] = useState(null); // { parsed, fileName, customerId, customerLabel }
    const [pendingCustomerResolve, setPendingCustomerResolve] = useState(null); // { parsed, fileName }
    const [importBusy, setImportBusy] = useState(false);

    const handleProjectExcelFile = useCallback(async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
            const { parseExcelForEstimate } = await loadChunk(() => import('./utils/excelImportUtils'));
            const parsed = await parseExcelForEstimate(file);
            if (!parsed.items || parsed.items.length === 0) {
                showToast('取り込めるデータが見つかりませんでした', 'error');
                return;
            }
            if (!parsed.customerName) {
                // 顧客名が無い場合は既存顧客を選ぶモーダルへ（customer_id は NOT NULL）
                setPendingCustomerResolve({ parsed, fileName: file.name });
                return;
            }
            const matched = customers.find(c => c.name === parsed.customerName);
            if (matched) {
                setPendingImport({ parsed, fileName: file.name, customerId: matched.id, customerLabel: matched.name });
            } else {
                setPendingCustomerResolve({ parsed, fileName: file.name });
            }
        } catch (err) {
            showToast('Excelの読み込みに失敗しました: ' + err.message, 'error');
        }
    }, [showToast, customers]);

    const handleImportRegisterCustomer = useCallback(async () => {
        if (!pendingCustomerResolve) return;
        const { parsed, fileName } = pendingCustomerResolve;
        if (!parsed.customerName) return;
        const created = await handleCreateCustomer(parsed.customerName);
        if (!created) {
            showToast('顧客の登録に失敗しました', 'error');
            return;
        }
        setPendingCustomerResolve(null);
        setPendingImport({ parsed, fileName, customerId: created.id, customerLabel: created.name });
    }, [pendingCustomerResolve, handleCreateCustomer, showToast]);

    const handleImportLinkCustomer = useCallback((selectedId) => {
        if (!pendingCustomerResolve) return;
        const { parsed, fileName } = pendingCustomerResolve;
        const target = customers.find(c => String(c.id) === String(selectedId));
        setPendingCustomerResolve(null);
        setPendingImport({ parsed, fileName, customerId: target?.id ?? null, customerLabel: target?.name || '' });
    }, [pendingCustomerResolve, customers]);

    const existingSiteNames = useMemo(() => projects.map(p => p.siteName), [projects]);

    const handleConfirmImport = useCallback(async (projectName) => {
        if (!pendingImport) return;
        setImportBusy(true);
        try {
            const id = await projectOps.importProjectFromExcel({
                parsed: pendingImport.parsed,
                fileName: pendingImport.fileName,
                customerId: pendingImport.customerId,
                projectName,
            });
            if (id) setPendingImport(null);
        } finally {
            setImportBusy(false);
        }
    }, [pendingImport, projectOps]);

    const groupedProjects = useMemo(() => {
        const groups = { [PROJECT_STATUS.ESTIMATE]: [], [PROJECT_STATUS.SCHEDULED]: [], [PROJECT_STATUS.IN_PROGRESS]: [], [PROJECT_STATUS.COMPLETED]: [] };
        (dashboardStats.displayProjects || []).forEach(p => {
            const st = p.status || PROJECT_STATUS.ESTIMATE;
            if (groups[st]) groups[st].push(p);
        });
        return groups;
    }, [dashboardStats.displayProjects]);

    // リスト/コンパクト表示用：サブタブ（工事一覧/見積/完了）の表示ルールを適用したフラットな一覧
    // カンバンの各カラムと同じフィルタ条件（show_on_home の扱い）を踏襲する
    const dashboardVisibleProjects = useMemo(() => {
        return (dashboardStats.displayProjects || []).filter(p => {
            const st = p.status || PROJECT_STATUS.ESTIMATE;
            if (dashboardSubTab === 'estimate') return st === PROJECT_STATUS.ESTIMATE && p.show_on_home === false;
            if (dashboardSubTab === 'completed') return st === PROJECT_STATUS.COMPLETED && p.show_on_home === false;
            // 'all'：見積・完了は show_on_home=false のものを非表示
            if (st === PROJECT_STATUS.ESTIMATE || st === PROJECT_STATUS.COMPLETED) return p.show_on_home !== false;
            return true;
        });
    }, [dashboardStats.displayProjects, dashboardSubTab]);


    // 認証が確定し、ログイン済みになってからデータを取得する。
    // （未認証のまま fetchAllData を走らせると RLS で空の結果が返り、
    //   ログイン直後に一覧が空のまま表示されてしまうため）
    useEffect(() => {
        // 管理者画面の権限がないアカウントではマスタ一括取得自体を行わない
        if (isAuthLoading || !hasAdminAccess) return;
        fetchAllData(null, setActiveProjectId);
    }, [fetchAllData, isAuthLoading, hasAdminAccess]);

    useEffect(() => {
        if (activeProjectId) {
            localStorage.setItem('cost-app-activeProjectId', JSON.stringify(activeProjectId));
        }
    }, [activeProjectId]);

    // アクティブプロジェクトの変更を監視し、詳細データが空であれば遅延ロードする
    useEffect(() => {
        if (activeProjectId) {
            const activeProj = projects.find(p => p.id === activeProjectId);
            if (activeProj && activeProj._isLoaded === false) {
                fetchProjectDetails(activeProjectId);
            }
        }
    }, [activeProjectId, projects, fetchProjectDetails]);

    const exportProjectExcel = async () => {
        try {
            const { exportToExcel } = await loadExcelExport();
            exportToExcel(projectOps.activeProject, dashboardStats.summaryData);
        } catch (e) {
            console.error(e);
            showToast('Excelの出力に失敗しました', 'error');
        }
    };

    const handleExportToExcel = () => {
        if (!projectOps.activeProject || !projectOps.activeProject.masterData || projectOps.activeProject.masterData.length === 0) {
            showToast('出力するデータがありません。', 'error');
            return;
        }
        exportProjectExcel();
    };

    const exportWorkerReport = async () => {
        const modalVal = workerOps.exportModalWorker;
        if (!modalVal || !exportWeekStart) return;
        const workerNames = Array.isArray(modalVal) ? modalVal : [modalVal];
        setIsLoading(true);

        try {
            const days = buildWeekDays(exportWeekStart);
            const weekPrefix = buildWeekPrefix(exportWeekStart);

            const workersDataList = await fetchWeeklyReportData({
                workerNames,
                days,
                projects,
                workers,
            });

            if (workersDataList.length > 0) {
                const { generateMultipleWorkersReportExcel } = await loadExcelExport();
                generateMultipleWorkersReportExcel(workersDataList, weekPrefix);
            }

            workerOps.setExportModalWorker(null);
            if (workerNames.length > 1) {
                showToast(`${workerNames.length}名分の日報を1つのExcelにまとめて出力しました`, 'success');
            } else {
                showToast('日報Excelを出力しました', 'success');
            }
            const breakWarning = getBreakSettingsWarning(workersDataList);
            if (breakWarning) showToast(breakWarning, 'warning');

        } catch (e) {
            console.error(e);
            showToast("出力処理中にエラーが発生しました。", 'error');
        } finally {
            setIsLoading(false);
        }
    };

    // PDF出力
    const exportWorkerReportPDF = async () => {
        const modalVal = workerOps.exportModalWorker;
        if (!modalVal || !exportWeekStart) return;
        const workerNames = Array.isArray(modalVal) ? modalVal : [modalVal];
        setIsLoading(true);
        try {
            const days = buildWeekDays(exportWeekStart);
            const weekPrefix = buildWeekPrefix(exportWeekStart);

            // 会社休日の取得
            const holidayData = await fetchCompanyHolidays();

            const workersDataList = await fetchWeeklyReportData({
                workerNames,
                days,
                projects,
                workers,
            });

            if (workersDataList.length > 0) {
                generateMultipleWorkersReportPDF(workersDataList, weekPrefix, holidayData || []);
            }

            workerOps.setExportModalWorker(null);
            if (workerNames.length > 1) {
                showToast(`${workerNames.length}名分の日報をまとめてPDF出力しました`, 'success');
            } else {
                showToast('日報PDFを出力しました', 'success');
            }
            const breakWarning = getBreakSettingsWarning(workersDataList);
            if (breakWarning) showToast(breakWarning, 'warning');
        } catch (e) {
            console.error(e);
            showToast(e?.message || 'PDF出力中にエラーが発生しました。', 'error');
        } finally {
            setIsLoading(false);
        }
    };

    // PDF保存（印刷画面を通さずにPDFファイルをダウンロード）
    const downloadWorkerReportPDFFile = async () => {
        const modalVal = workerOps.exportModalWorker;
        if (!modalVal || !exportWeekStart) return;
        const workerNames = Array.isArray(modalVal) ? modalVal : [modalVal];
        setIsLoading(true);
        try {
            const days = buildWeekDays(exportWeekStart);
            const weekPrefix = buildWeekPrefix(exportWeekStart);
            const [holidayData, workersDataList, { downloadWorkerReportPDF }] = await Promise.all([
                fetchCompanyHolidays(),
                fetchWeeklyReportData({ workerNames, days, projects, workers }),
                // PDF 生成ライブラリは大きいので、使うときに読み込む
                import('./WorkerReportPDF'),
            ]);
            if (workersDataList.length === 0) {
                showToast('出力できる日報がありません', 'error');
                return;
            }
            const result = await downloadWorkerReportPDF(workersDataList, weekPrefix, holidayData || [], {
                confirmShare: () => confirm({
                    title: '日報PDFができました',
                    message: '共有メニューを開きます。「"ファイル"に保存」を選ぶと保存できます。',
                    confirmText: '共有メニューを開く',
                    variant: 'primary',
                }),
            });
            if (result === 'cancelled') return;
            workerOps.setExportModalWorker(null);
            if (result === 'downloaded') {
                showToast(workerNames.length > 1 ? `${workerNames.length}名分の日報PDFを保存しました` : '日報PDFを保存しました', 'success');
            }
            const breakWarning = getBreakSettingsWarning(workersDataList);
            if (breakWarning) showToast(breakWarning, 'warning');
        } catch (e) {
            console.error(e);
            showToast(e?.message || 'PDF保存中にエラーが発生しました。', 'error');
        } finally {
            setIsLoading(false);
        }
    };


    if (isAuthLoading) {
        return <div className="min-h-screen flex items-center justify-center bg-slate-50"><Loader2 className="w-8 h-8 animate-spin text-blue-500" /></div>;
    }

    if (isPasswordRecovery) {
        return <ResetPasswordScreen />;
    }

    if (!isAuthenticated) {
        return <LoginScreen />;
    }

    if (!hasAdminAccess) {
        return <NoPermissionScreen currentStaff={currentStaff} currentWorker={currentWorker} onSignOut={signOut} />;
    }

    if (isLoading && projects.length === 0) {
        return <div className="min-h-screen flex items-center justify-center bg-slate-50"><Loader2 className="w-8 h-8 animate-spin text-blue-500" /></div>;
    }

    if (showHome) {
        return (
            <>
                <HomeLanding
                    staffName={currentStaff?.name}
                    onSignOut={signOut}
                    certAlert={certAlert}
                    certAlertDays={CERT_EXPIRY_WARNING_DAYS}
                    paidLeaveAlert={paidLeaveAlert}
                    onOpenMyPaidLeave={openMyPaidLeave}
                    onNavigate={navigateFromHome}
                    feed={(
                        <LeaveFeedPanel
                            userKey={currentStaff?.id ?? null}
                            canDelete={isSystemAdminRole(currentStaff?.role)}
                            onOpen={() => navigateFromHome('workers', { subTab: EMPLOYEES_SUB_TAB.PAID_LEAVE, paidLeaveRequests: true })}
                        />
                    )}
                />
                {showMyPaidLeave && <MyLeaveDialog onClose={closeMyPaidLeave} unrestricted={isLeaveUnrestrictedRole(currentStaff?.role)} />}
            </>
        );
    }

    // 見積エディタ表示中は <main> の overflow-hidden を外す必要がある:
    // overflow が visible 以外の祖先は position:sticky の基準になってしまい、
    // スクロールしない <main> が基準になると左ナビ（PageNav）の sticky が効かなくなるため。
    const isEstimateEditorOpen = activeTab === 'estimate' && estimateEditId !== undefined;

    return (
        <div className="min-h-screen bg-slate-50 p-4 md:p-8 font-sans text-slate-900">
            <div className={`${activeTab === 'assignment' || activeTab === 'dashboard' || activeTab === 'estimate' ? 'max-w-none px-4 xl:px-8' : 'max-w-6xl'} mx-auto`}>
                <header className="mb-6">
                    <div className="flex flex-col gap-4">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                            <h1 className="text-2xl font-bold text-slate-800 shrink-0">
                                <button
                                    onClick={() => setShowHome(true)}
                                    title="トップページへ戻る"
                                    className="flex items-center gap-2 hover:opacity-80 transition"
                                >
                                    <img src={logoUrl} alt="" className="w-32 h-32 object-contain" />
                                    CostNavi
                                </button>
                            </h1>
                            <nav className="bg-white p-2 rounded-lg shadow-sm border flex gap-1 overflow-x-auto">
                                {[
                                    { key: 'dashboard', label: '現場管理', Icon: Home },
                                    { key: 'assignment', label: '配置表', Icon: Calendar },
                                    { key: 'daily_report', label: '日報', Icon: FileText },
                                    { key: 'estimate', label: '見積', Icon: Clipboard },
                                    { key: 'workers', label: '従業員', Icon: Users },
                                    { key: 'subcontractors', label: '協力業者', Icon: Building2 },
                                    { key: 'paint_db', label: 'データベース', Icon: Database },
                                    { key: 'settings', label: '設定', Icon: Settings },
                                ].map(({ key, label, Icon }) => (
                                    <button key={key} onClick={() => setActiveTab(key)} className={`relative px-4 py-2 rounded-md transition font-bold whitespace-nowrap flex items-center gap-1.5 ${activeTab === key ? 'bg-blue-600 text-white' : 'hover:bg-slate-100 text-slate-600'}`}>
                                        <Icon size={16} />
                                        {label}
                                        {key === 'estimate' && myEstimateActionCount > 0 && (
                                            <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none"
                                                aria-label={`対応が必要な見積 ${myEstimateActionCount}件`}>
                                                {myEstimateActionCount}
                                            </span>
                                        )}
                                        {key === 'workers' && paidLeaveAlert.proxy > 0 && (
                                            <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none"
                                                aria-label={`承認者のいない有給の承認待ち ${paidLeaveAlert.proxy}件`}>
                                                {paidLeaveAlert.proxy}
                                            </span>
                                        )}
                                        {key === 'settings' && unreadPasswordLogCount > 0 && (
                                            <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                                                {unreadPasswordLogCount}
                                            </span>
                                        )}
                                    </button>
                                ))}
                            </nav>
                            <div className="flex items-center gap-2 shrink-0">
                                {currentStaff?.name && (
                                    <span className="text-sm font-bold text-slate-500 whitespace-nowrap">{currentStaff.name} </span>
                                )}
                                <button
                                    onClick={openMyPaidLeave}
                                    aria-label={leaveNotices.total > 0 ? `自分の休み: ${leaveNotices.label}` : '自分の休み'}
                                    title={leaveNotices.total > 0 ? `自分の休み（${leaveNotices.label}）` : '自分の休み（有給・振休の入力・承認）'}
                                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg transition shadow-sm border font-bold text-sm whitespace-nowrap text-slate-600 bg-white border-slate-200 hover:bg-slate-50"
                                >
                                    <CalendarCheck size={18} />
                                    自分の休み
                                    {leaveNotices.total > 0 && (
                                        <span className="min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold leading-none"
                                            aria-hidden="true">
                                            {leaveNotices.total}
                                        </span>
                                    )}
                                </button>
                                <button
                                    onClick={() => setIsHelpOpen(v => !v)}
                                    aria-label="このタブのヘルプ"
                                    title="このタブのヘルプ"
                                    aria-expanded={isHelpOpen}
                                    className={`flex items-center gap-1.5 px-3 py-2 rounded-lg transition shadow-sm border font-bold text-sm whitespace-nowrap ${isHelpOpen ? 'text-white bg-blue-600 border-blue-600 hover:bg-blue-700' : 'text-blue-600 bg-white border-blue-300 hover:bg-blue-50 hover:border-blue-400'}`}
                                >
                                    <HelpCircle size={18} />
                                    ヘルプ
                                </button>
                                <button
                                    onClick={signOut}
                                    aria-label="ログアウト"
                                    title="ログアウト"
                                    className="p-2 text-slate-400 hover:text-red-600 hover:bg-white rounded-lg transition shadow-sm border border-transparent hover:border-red-200"
                                >
                                    <LogOut size={18} />
                                </button>
                            </div>
                        </div>

                        {(myEstimateActionCount > 0 || pendingRequestCount > 0) && (
                            <div className="flex flex-col gap-1.5">
                                {/* 自分が動く件は1件ずつ出し、押したらその見積を直接開く（P1-5） */}
                                {estimateActions.mine.slice(0, ESTIMATE_ACTION_SHOW_MAX).map(item => (
                                    <button
                                        type="button"
                                        key={`${item.kind}-${item.estimate.id}`}
                                        onClick={() => openEstimate(item.estimate.id)}
                                        className="flex items-center gap-2 px-3 py-2 min-h-[44px] rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm font-bold text-left hover:bg-red-100 transition"
                                    >
                                        <Bell size={16} className="shrink-0" aria-hidden="true" />
                                        <span className="flex-1 truncate">{estimateActionLabel(item)}</span>
                                        <span className="shrink-0 text-xs underline underline-offset-2">開く</span>
                                    </button>
                                ))}
                                {myEstimateActionCount > ESTIMATE_ACTION_SHOW_MAX && (
                                    <button
                                        type="button"
                                        onClick={() => { setActiveTab('estimate'); setEstimateEditId(undefined); }}
                                        className="px-3 py-2 rounded-lg text-red-700 text-sm font-bold text-left hover:bg-red-50 transition"
                                    >
                                        ほか{myEstimateActionCount - ESTIMATE_ACTION_SHOW_MAX}件は見積一覧で確認
                                    </button>
                                )}
                                {pendingRequestCount > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => (pendingRequestCount === 1
                                            ? openEstimate(estimateActions.waiting[0].id)
                                            : (setActiveTab('estimate'), setEstimateEditId(undefined)))}
                                        className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 text-sm font-bold text-left hover:bg-slate-100 transition"
                                    >
                                        <Clock size={16} className="shrink-0" aria-hidden="true" />
                                        {pendingRequestCount}件の承認依頼を、承認者の確認待ちです
                                    </button>
                                )}
                            </div>
                        )}

                    </div>
                </header>

                <main className={`bg-white rounded-xl shadow-md border border-slate-200 min-h-[500px] ${isEstimateEditorOpen ? '' : 'overflow-hidden'}`}>
                    <Suspense fallback={<div className="p-8 text-center text-sm text-slate-500" role="status">読み込み中…</div>}>
                    {isLoading && <div className="h-1 bg-blue-100 overflow-hidden"><div className="w-1/2 h-full bg-blue-500 animate-pulse"></div></div>}

                    {activeTab === 'dashboard' && (
                        <div className={`p-6 bg-slate-100 min-h-full ${isLoading ? 'opacity-50 pointer-events-none' : ''}`}>
                            {/* サブホーム切り替えタブ */}
                            <div className="flex gap-2 mb-6">
                                {[
                                    { key: 'all', label: '工事一覧' },
                                    { key: 'estimate', label: '見積' },
                                    { key: 'completed', label: '完了' }
                                ].map(({ key, label }) => (
                                    <button
                                        key={key}
                                        onClick={() => setDashboardSubTab(key)}
                                        onDragOver={(e) => e.preventDefault()}
                                        onDragEnter={() => setIsDragOverTab(prev => ({ ...prev, [key]: true }))}
                                        onDragLeave={() => setIsDragOverTab(prev => ({ ...prev, [key]: false }))}
                                        onDrop={() => handleTabDrop(key)}
                                        className={`px-6 py-2.5 rounded-xl font-black text-sm transition-all shadow-sm border-2 duration-200
                                            ${dashboardSubTab === key 
                                                ? 'bg-blue-600 text-white border-blue-600 scale-[1.02] shadow-md' 
                                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                                            }
                                            ${isDragOverTab[key] 
                                                ? 'bg-amber-100 border-amber-400 text-amber-800 animate-pulse scale-105 border-dashed border-2 shadow-lg' 
                                                : ''
                                            }
                                        `}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>

                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                                <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
                                    <Home className="text-blue-600" /> 
                                    {dashboardSubTab === 'all' && '登録済み工事一覧'}
                                    {dashboardSubTab === 'estimate' && '見積サブホーム（非表示工事）'}
                                    {dashboardSubTab === 'completed' && '完了サブホーム（非表示工事）'}
                                </h2>

                                {projects.length > 0 && (
                                    <div className="flex items-center gap-2 w-full md:w-auto">
                                        <button
                                            onClick={projectOps.addNewProject}
                                            title="新しい現場を追加"
                                            className="px-3 py-2 bg-white text-slate-600 flex items-center gap-2 hover:text-blue-600 hover:border-blue-200 rounded-lg transition shadow-sm border border-slate-200 text-sm font-bold whitespace-nowrap shrink-0"
                                        >
                                            <PlusCircle size={18} />
                                            新しい現場を追加
                                        </button>
                                        <ImportExcelButton
                                            onClick={() => importFileRef.current?.click()}
                                            className="px-3 py-2 bg-white text-slate-600 flex items-center gap-2 hover:text-blue-600 hover:border-blue-200 rounded-lg transition shadow-sm border border-slate-200 text-sm font-bold whitespace-nowrap shrink-0"
                                        />
                                        <div className="relative group flex-1 md:w-64">
                                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4 group-focus-within:text-blue-500 transition-colors" />
                                            <input
                                                type="text"
                                                placeholder="工事名で検索..."
                                                className="pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:border-blue-400 focus:ring-4 focus:ring-blue-50 outline-none w-full font-bold text-slate-700 transition-all shadow-sm"
                                                value={dashboardStats.searchQuery}
                                                onChange={(e) => dashboardStats.setSearchQuery(e.target.value)}
                                            />
                                        </div>
                                        <DashboardViewSwitcher viewMode={dashboardViewMode} onChange={handleViewModeChange} />
                                    </div>
                                )}
                            </div>

                            {projects.length === 0 ? (
                                <div className="text-center py-20 bg-white rounded-xl border border-dashed border-slate-300">
                                    <FolderGit2 className="mx-auto w-16 h-16 text-slate-300 mb-4" />
                                    <p className="text-slate-500 font-bold mb-4">まだ現場が登録されていません</p>
                                    <button onClick={projectOps.addNewProject} className="bg-blue-600 text-white px-6 py-3 rounded-lg font-bold shadow-md hover:bg-blue-700 transition flex items-center gap-2 mx-auto">
                                        <PlusCircle size={20} /> 新しい現場を作成
                                    </button>
                                    <ImportExcelButton onClick={() => importFileRef.current?.click()} iconSize={20} className="mt-3 bg-white text-slate-600 border border-slate-300 px-6 py-3 rounded-lg font-bold shadow-sm hover:text-blue-600 hover:border-blue-200 transition flex items-center gap-2 mx-auto" />
                                </div>
                            ) : dashboardStats.displayProjects.length === 0 ? (
                                <div className="text-center py-10 bg-white rounded-xl border border-dashed border-slate-300 text-slate-400 font-bold">該当する条件の現場がありません。</div>
                            ) : dashboardViewMode === DASHBOARD_VIEW_MODE.LIST ? (
                                <ProjectListView
                                    projects={dashboardVisibleProjects}
                                    workers={workers}
                                    onOpenProject={(id) => { setActiveProjectId(id); setActiveTab('master'); }}
                                    onStatusChange={handleStatusSelect}
                                />
                            ) : dashboardViewMode === DASHBOARD_VIEW_MODE.COMPACT ? (
                                <ProjectCompactView
                                    projects={dashboardVisibleProjects}
                                    onOpenProject={(id) => { setActiveProjectId(id); setActiveTab('master'); }}
                                />
                            ) : (
                                <div className="flex flex-row gap-4 overflow-x-auto pb-4 items-start">
                                    {PROJECT_STATUS_LIST.filter(status => {
                                        if (dashboardSubTab === 'estimate') return status === PROJECT_STATUS.ESTIMATE;
                                        if (dashboardSubTab === 'completed') return status === PROJECT_STATUS.COMPLETED;
                                        return true;
                                    }).map(status => {
                                        let columnProjects = [];
                                        const rawProjects = groupedProjects[status] || [];
                                        if (dashboardSubTab === 'all') {
                                            if (status === PROJECT_STATUS.ESTIMATE || status === PROJECT_STATUS.COMPLETED) {
                                                columnProjects = rawProjects.filter(p => p.show_on_home !== false);
                                            } else {
                                                columnProjects = rawProjects;
                                            }
                                        } else if (dashboardSubTab === 'estimate') {
                                            columnProjects = rawProjects.filter(p => p.show_on_home === false);
                                        } else if (dashboardSubTab === 'completed') {
                                            columnProjects = rawProjects.filter(p => p.show_on_home === false);
                                        }

                                        const ITEMS_PER_PAGE = 10;
                                        const totalPages = Math.max(1, Math.ceil(columnProjects.length / ITEMS_PER_PAGE));
                                        const currentPage = dashboardPages[status] || 1;
                                        
                                        const validPage = Math.min(Math.max(1, currentPage), totalPages);
                                        const startIndex = (validPage - 1) * ITEMS_PER_PAGE;
                                        const visibleProjects = columnProjects.slice(startIndex, startIndex + ITEMS_PER_PAGE);

                                        const handlePageChange = (newPage) => {
                                            setDashboardPages(prev => ({ ...prev, [status]: newPage }));
                                        };

                                        return (
                                            <div 
                                                key={status} 
                                                onDragOver={(e) => e.preventDefault()}
                                                onDrop={(e) => handleColumnDrop(e, status)}
                                                className="flex flex-col flex-1 min-w-[280px] sm:min-w-[320px] w-full bg-slate-200/50 rounded-xl p-3"
                                            >
                                                <div className="flex items-center justify-between mb-3 px-1">
                                                    <h3 className="font-bold text-slate-700 flex items-center gap-2">
                                                        <span className={`w-3 h-3 rounded-full ${PROJECT_STATUS_COLOR[status] || 'bg-slate-400'}`}></span>
                                                        {status}
                                                    </h3>
                                                    <span className="text-xs font-bold text-slate-500 bg-white px-2 py-0.5 rounded-full shadow-sm">{columnProjects.length}件</span>
                                                </div>

                                                <div 
                                                    onDragOver={(e) => e.preventDefault()}
                                                    onDrop={(e) => handleColumnDrop(e, status)}
                                                    className="flex flex-col gap-3 flex-1"
                                                >
                                                    {visibleProjects.map(proj => (
                                                        <div
                                                            key={proj.id}
                                                            onDragOver={(e) => handleDragOverCard(e, proj.id)}
                                                            onDragEnd={handleDragEnd}
                                                            onDrop={(e) => handleCardDrop(e, status, proj.id)}
                                                            className={`bg-white rounded-lg border-2 shadow-sm hover:shadow-md hover:-translate-y-0.5 hover:border-blue-400 transition-all overflow-hidden flex flex-col group p-4
                                                                ${draggedProjectId === proj.id ? 'opacity-40 border-dashed border-blue-300' : 'border-slate-200'}
                                                                ${dragOverProjectId === proj.id && dragOverPosition === 'before' ? 'shadow-[inset_0_4px_0_0_#3b82f6]' : ''}
                                                                ${dragOverProjectId === proj.id && dragOverPosition === 'after' ? 'shadow-[inset_0_-4px_0_0_#3b82f6]' : ''}
                                                            `}
                                                        >
                                                            {/* 操作バー：ドラッグハンドル（PC）＋ステータス変更（タッチ対応） */}
                                                            <div className="flex items-center justify-between mb-2 -mt-1">
                                                                <span
                                                                    draggable="true"
                                                                    onDragStart={(e) => handleDragStart(e, proj.id)}
                                                                    onDragEnd={handleDragEnd}
                                                                    onClick={(e) => e.stopPropagation()}
                                                                    role="button"
                                                                    aria-label="ドラッグして並び替え・ステータス変更"
                                                                    title="ドラッグして並び替え・ステータス変更"
                                                                    className="hidden sm:inline-flex items-center text-slate-300 hover:text-slate-500 cursor-grab active:cursor-grabbing p-1 -ml-1 rounded"
                                                                >
                                                                    <GripVertical size={16} />
                                                                </span>
                                                                <select
                                                                    value={status}
                                                                    onClick={(e) => e.stopPropagation()}
                                                                    onChange={(e) => { e.stopPropagation(); handleStatusSelect(proj.id, e.target.value); }}
                                                                    aria-label="ステータスを変更"
                                                                    title="ステータスを変更"
                                                                    className="ml-auto text-[11px] font-bold text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-1.5 py-0.5 outline-none focus:border-blue-400 cursor-pointer"
                                                                >
                                                                    {PROJECT_STATUS_LIST.map(s => <option key={s} value={s}>{s}</option>)}
                                                                </select>
                                                            </div>

                                                            {/* 本文：クリックで詳細へ */}
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setActiveProjectId(proj.id);
                                                                    setActiveTab('master');
                                                                }}
                                                                className="text-left cursor-pointer flex flex-col flex-1 w-full"
                                                            >
                                                                <div className="mb-3">
                                                                    <h4 className="font-bold text-slate-800 line-clamp-2 leading-tight group-hover:text-blue-700 transition-colors text-sm">
                                                                        {proj.siteName}
                                                                    </h4>
                                                                    <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-500 font-medium">
                                                                        <User size={12} className="text-slate-400" />
                                                                        {proj.foreman_worker_id ? (workers.find(w => w.id === proj.foreman_worker_id)?.name || '未設定') : '職長未設定'}
                                                                    </div>
                                                                </div>

                                                                <div className="mt-auto pt-2 border-t border-slate-100 w-full">
                                                                    <div className="flex justify-between items-end mb-1">
                                                                        <span className="text-xs font-bold text-slate-500">進捗 {proj.overallProgress}%</span>
                                                                        <span className={`text-xs font-bold ${proj.predictedProfitLoss == null ? 'text-slate-400' : proj.predictedProfitLoss >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                                                            {formatProfitLoss(proj.predictedProfitLoss)}
                                                                        </span>
                                                                    </div>
                                                                    <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                                                                        <div className={`h-full rounded-full ${PROJECT_STATUS_COLOR[status] || 'bg-slate-400'}`} style={{ width: `${Math.min(100, Math.max(0, proj.overallProgress))}%` }}></div>
                                                                    </div>
                                                                </div>
                                                            </button>
                                                        </div>
                                                    ))}
                                                    {visibleProjects.length === 0 && (
                                                        <div className="text-center py-8 text-xs text-slate-400 font-bold border-2 border-dashed border-slate-300 rounded-lg">
                                                            なし
                                                        </div>
                                                    )}
                                                </div>

                                                {totalPages > 1 && (
                                                    <div className="flex items-center justify-between mt-4 px-2 text-xs font-bold text-slate-500 select-none bg-white py-1.5 rounded-lg shadow-sm border border-slate-100">
                                                        <button 
                                                            disabled={validPage <= 1}
                                                            onClick={(e) => { e.stopPropagation(); handlePageChange(validPage - 1); }}
                                                            className="hover:text-blue-600 disabled:opacity-30 disabled:hover:text-slate-500 transition px-2 py-1 flex items-center gap-1"
                                                        >
                                                            &lt; 前
                                                        </button>
                                                        <span className="tracking-widest">{validPage}<span className="text-[10px] text-slate-300 mx-1">/</span>{totalPages}</span>
                                                        <button 
                                                            disabled={validPage >= totalPages}
                                                            onClick={(e) => { e.stopPropagation(); handlePageChange(validPage + 1); }}
                                                            className="hover:text-blue-600 disabled:opacity-30 disabled:hover:text-slate-500 transition px-2 py-1 flex items-center gap-1"
                                                        >
                                                            次 &gt;
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    {activeTab === 'master' && (
                        <MasterTab
                            activeProject={projectOps.activeProject}
                            isLoading={isLoading}
                            removeProject={projectOps.removeProject}
                            updateLayer={projectOps.updateLayer}
                            handleSiteNameBlur={projectOps.handleSiteNameBlur}
                            handleProjectStatusChange={projectOps.handleProjectStatusChange}
                            handleForemanChange={projectOps.handleForemanChange}
                            handleSiteManagersChange={projectOps.handleSiteManagersChange}
                            handleProjectDateChange={projectOps.handleProjectDateChange}
                            workers={employeeWorkers}
                            subcontractorOps={subcontractorOps}
                            customers={customers}
                            onCreateCustomer={handleCreateCustomer}
                            updateMasterItemLocal={projectOps.updateMasterItemLocal}
                            saveMasterItemDB={projectOps.saveMasterItemDB}
                            reorderMasterItems={projectOps.reorderMasterItems}
                            removeMasterItem={projectOps.removeMasterItem}
                            addMasterItem={projectOps.addMasterItem}
                            HOURLY_WAGE={hourlyWage}
                            // Props for DashboardTab
                            summaryData={dashboardStats.summaryData}
                            saveProgressDB={projectOps.saveProgressDB}
                            handleExportToExcel={exportProjectExcel}
                            // Props for InputTab
                            addRecord={projectOps.addRecord}
                            updateRecordField={projectOps.updateRecordField}
                            removeRecord={projectOps.removeRecord}
                            focusedWorkerRow={workerOps.focusedWorkerRow}
                            setFocusedWorkerRow={workerOps.setFocusedWorkerRow}
                            addSubcontractorRecord={projectOps.addSubcontractorRecord}
                            updateSubcontractorRecordField={projectOps.updateSubcontractorRecordField}
                            removeSubcontractorRecord={projectOps.removeSubcontractorRecord}
                            // Deletion Modal Props
                        />
                    )}

                    {activeTab === 'daily_report' && (
                        <DailyReportTab
                            isLoading={isLoading}
                            workers={employeeWorkers}
                            workerSummaryData={dashboardStats.workerSummaryData}
                            setExportModalWorker={workerOps.setExportModalWorker}
                        />
                    )}

                    {activeTab === 'workers' && (
                        <EmployeesSection subTab={workersSubTab} onSubTabChange={setWorkersSubTab}>
                            {workersSubTab === EMPLOYEES_SUB_TAB.PAID_LEAVE ? (
                                <PaidLeaveTab workers={employeeWorkers} openRequests={openPaidLeaveRequests}
                                    onOpenedRequests={() => setOpenPaidLeaveRequests(false)} />
                            ) : (
                                <WorkersTab
                                    isLoading={isLoading}
                                    workers={employeeWorkers}
                                    addWorker={workerOps.addWorker}
                                    handleWorkerReorder={workerOps.handleWorkerReorder}
                                    openEditWorkerModal={workerOps.openEditWorkerModal}
                                    removeWorker={workerOps.removeWorker}
                                    canManageLogins={isAdminRole(currentStaff?.role)}
                                    isSystemAdmin={isSystemAdminRole(currentStaff?.role)}
                                    markWorkerLoginLinked={workerOps.markWorkerLoginLinked}
                                    toggleWorkerAssignmentVisibility={workerOps.toggleWorkerAssignmentVisibility}
                                    showToast={showToast}
                                />
                            )}
                        </EmployeesSection>
                    )}

                    {activeTab === 'subcontractors' && (
                        <SubcontractorsTab
                            isLoading={isLoading}
                            subcontractorOps={subcontractorOps}
                        />
                    )}

                    {activeTab === 'settings' && (
                        <SystemSettingsTab
                            hourlyWage={hourlyWage}
                            setHourlyWage={setHourlyWage}
                            isGeminiEnabled={isGeminiEnabled}
                            setIsGeminiEnabled={setIsGeminiEnabled}
                            isLoading={isLoading}
                            setIsLoading={setIsLoading}
                            workers={employeeWorkers}
                            fetchAllData={fetchAllData}
                            onPasswordLogsViewed={refreshPasswordLogUnread}
                            onCustomersChanged={setCustomers}
                            initialSubTab={settingsSubTab}
                        />
                    )}

                    {activeTab === 'paint_db' && (
                        <DatabaseTab />
                    )}

                    {activeTab === 'assignment' && (
                        <AssignmentChartTab
                            projects={projects}
                            workers={workers}
                            allProjectsSummary={dashboardStats.allProjectsSummary || []}
                            setActiveTab={setActiveTab}
                            setActiveProjectId={setActiveProjectId}
                            setProjects={setProjects}
                            customers={customers}
                        />
                    )}

                    {activeTab === 'estimate' && (
                        estimateEditId === undefined ? (
                            // 一覧画面
                            <EstimateList
                                onEdit={(id) => setEstimateEditId(id === null ? null : id)}
                            />
                        ) : (
                            // 新規作成 or 編集画面
                            <Suspense fallback={<div className="p-8 text-center text-sm text-slate-500" role="status">見積エディタを読み込み中…</div>}>
                            <EstimateEditor
                                key={estimateEditorKey}
                                estimateId={estimateEditId}  // null=新規, number=編集
                                onBack={() => setEstimateEditId(undefined)}
                                onSaved={(savedId) => {
                                    // 保存後も編集画面に留まる（一覧へは戻らない）。
                                    // 新規作成直後は id を採番済みのものに更新し、以後の保存が更新として扱われるようにする。
                                    if (savedId !== undefined && savedId !== estimateEditId) {
                                        setEstimateEditId(savedId);
                                    }
                                    fetchAllData(activeProjectId, setActiveProjectId);
                                }}
                                onStatusChanged={() => {
                                    // ステータスバッジ操作（保存を経由しない）でも
                                    // Projectsへの連携が発生しうるため、一覧を再取得する
                                    refreshEstimatesForBadge();
                                    fetchAllData(activeProjectId, setActiveProjectId);
                                }}
                            />
                            </Suspense>
                        )
                    )}
                    </Suspense>
                </main>

                <input
                    type="file"
                    accept=".xlsx,.xls"
                    ref={importFileRef}
                    onChange={handleProjectExcelFile}
                    className="hidden"
                />

                {/* Excel取込: 顧客の紐付け */}
                {pendingCustomerResolve && (
                    <CustomerResolveModal
                        customerName={pendingCustomerResolve.parsed.customerName}
                        customers={customers}
                        onRegisterNew={handleImportRegisterCustomer}
                        onLinkExisting={(id) => handleImportLinkCustomer(id)}
                        onCancel={() => setPendingCustomerResolve(null)}
                    />
                )}

                {/* Excel取込: 内容確認 */}
                {pendingImport && (
                    <ProjectExcelImportModal
                        parsed={pendingImport.parsed}
                        fileName={pendingImport.fileName}
                        customerLabel={pendingImport.customerLabel}
                        customerId={pendingImport.customerId}
                        existingSiteNames={existingSiteNames}
                        busy={importBusy}
                        onConfirm={handleConfirmImport}
                        onCancel={() => { if (!importBusy) setPendingImport(null); }}
                    />
                )}

                {/* 作業員別日報出力モーダル */}
                <ExportReportModal
                    isOpen={!!workerOps.exportModalWorker}
                    workerName={typeof workerOps.exportModalWorker === 'string' ? workerOps.exportModalWorker : null}
                    workerNames={Array.isArray(workerOps.exportModalWorker) ? workerOps.exportModalWorker : null}
                    exportWeekStart={exportWeekStart}
                    setExportWeekStart={setExportWeekStart}
                    onClose={() => workerOps.setExportModalWorker(null)}
                    onExport={exportWorkerReport}
                    onExportPDF={exportWorkerReportPDF}
                    onDownloadPDF={downloadWorkerReportPDFFile}
                    isLoading={isLoading}
                    projects={projects}
                    onDepartureSaved={async (projectIds) => {
                        // 損益画面の「移動（早出）」だけ取り直す（画面全体は読み込み中にしない）
                        try {
                            const rows = await fetchDeparturesByProjects(projectIds);
                            setProjects(prev => prev.map(p => (projectIds.includes(p.id)
                                ? { ...p, departures: rows.filter(d => d.project_id === p.id) }
                                : p)));
                        } catch (e) {
                            console.error('出発時間の再取得エラー:', e);
                            showToast('損益画面の移動時間を更新できませんでした。画面を読み込み直してください。', 'error');
                        }
                    }}
                />

                {/* 作業員詳細編集モーダル */}
                <WorkerEditModal
                    isOpen={workerOps.isWorkerModalOpen}
                    editingWorker={workerOps.editingWorker}
                    setEditingWorker={workerOps.setEditingWorker}
                    onClose={() => {
                        workerOps.setIsWorkerModalOpen(false);
                        workerOps.setEditingWorker(null);
                    }}
                    onSave={workerOps.saveWorker}
                />

                <HelpPanel isOpen={isHelpOpen} tabKey={activeTab} onClose={closeHelp} />

                {showMyPaidLeave && <MyLeaveDialog onClose={closeMyPaidLeave} unrestricted={isLeaveUnrestrictedRole(currentStaff?.role)} />}
            </div>
        </div>
    );
};

export default App;

