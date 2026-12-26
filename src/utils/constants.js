export const DEFAULT_MASTER_DATA = [
    { id: 'temp-1', task: '屋根：高圧洗浄・プライマー', target: 14 },
    { id: 'temp-2', task: '屋根：ウレタン防水', target: 73 },
];

// === プロジェクトステータス ===
export const PROJECT_STATUS = {
    ESTIMATE: '見積',
    SCHEDULED: '予定',
    IN_PROGRESS: '施工中',
    COMPLETED: '完了',
};
export const PROJECT_STATUS_LIST = [
    PROJECT_STATUS.ESTIMATE,
    PROJECT_STATUS.SCHEDULED,
    PROJECT_STATUS.IN_PROGRESS,
    PROJECT_STATUS.COMPLETED,
];

// ステータスごとの表示色（Tailwindクラス）
export const PROJECT_STATUS_COLOR = {
    [PROJECT_STATUS.ESTIMATE]:   'bg-orange-400',
    [PROJECT_STATUS.SCHEDULED]:  'bg-blue-400',
    [PROJECT_STATUS.IN_PROGRESS]:'bg-green-500',
    [PROJECT_STATUS.COMPLETED]:  'bg-slate-400',
};

// === ホーム画面 工事一覧の表示モード ===
export const DASHBOARD_VIEW_MODE = {
    KANBAN: 'kanban',
    LIST: 'list',
    COMPACT: 'compact',
};
export const DASHBOARD_VIEW_MODE_LIST = [
    DASHBOARD_VIEW_MODE.KANBAN,
    DASHBOARD_VIEW_MODE.LIST,
    DASHBOARD_VIEW_MODE.COMPACT,
];

// === 下請けの契約形態（SubcontractContracts.type） ===
export const CONTRACT_TYPE = {
    JOYO: '常用',   // 人工 × 単価
    UKEOI: '請負',  // 工事ごとの固定金額（期間内の人数は原価に算入しない）
};
export const CONTRACT_TYPE_LIST = [CONTRACT_TYPE.JOYO, CONTRACT_TYPE.UKEOI];

// === 作業員 属性 ===
export const WORKER_TYPE = {
    WORKER: '作業員',
    MANAGER: '管理',
    OFFICE: '事務',
};
export const WORKER_TYPE_LIST = [
    WORKER_TYPE.WORKER,
    WORKER_TYPE.MANAGER,
    WORKER_TYPE.OFFICE,
];

// === 雇用区分（Workers.employment_type。docs/specs/employee-master.md）===
// 仕事の種類（WORKER_TYPE）とは別。有給の比例付与と「役員は有給の対象外」の判定に使う。
// 値は DB の CHECK（20261214000000_employee_master.sql）と同じにすること。
export const EMPLOYMENT_TYPE = {
    REGULAR: 'regular',
    PART_TIME: 'part_time',
    OFFICER: 'officer',
};
export const EMPLOYMENT_TYPE_LABEL = {
    [EMPLOYMENT_TYPE.REGULAR]: '正社員',
    [EMPLOYMENT_TYPE.PART_TIME]: 'パート・アルバイト',
    [EMPLOYMENT_TYPE.OFFICER]: '役員',
};
export const EMPLOYMENT_TYPE_LIST = [
    EMPLOYMENT_TYPE.REGULAR,
    EMPLOYMENT_TYPE.PART_TIME,
    EMPLOYMENT_TYPE.OFFICER,
];

// === 有給の付与（docs/specs/paid-leave.md §3.1・3.6。DB の CHECK・get_paid_leave_balances と揃える）===
export const PAID_LEAVE_GRANT_STATUS = {
    CONFIRMED: 'confirmed', // 確定
    EXCLUDED: 'excluded',   // 付与の案を外した
};
export const PAID_LEAVE_GRANT_SOURCE = {
    AUTO: 'auto',           // 自動の案から確定
    MANUAL: 'manual',       // 手で追加
    MIGRATION: 'migration', // 使い始めの残日数
};
export const PAID_LEAVE_BALANCE_STATE = {
    ACTIVE: 'active',     // 使える
    FUTURE: 'future',     // 付与日がまだ
    EXPIRED: 'expired',   // 時効で消えた
    RESIGNED: 'resigned', // 退職で消えた
};

// === 有給の申請（docs/specs/paid-leave.md §3.2。DB の CHECK と揃える）===
export const PAID_LEAVE_REQUEST_STATUS = {
    PENDING: 'pending',     // 承認待ち
    APPROVED: 'approved',   // 承認済み
    REJECTED: 'rejected',   // 却下
    WITHDRAWN: 'withdrawn', // 承認前に取り下げ
    CANCELLED: 'cancelled', // 承認後に取り消し
};
export const PAID_LEAVE_REQUEST_STATUS_LABEL = {
    [PAID_LEAVE_REQUEST_STATUS.PENDING]: '承認待ち',
    [PAID_LEAVE_REQUEST_STATUS.APPROVED]: '承認済み',
    [PAID_LEAVE_REQUEST_STATUS.REJECTED]: '却下',
    [PAID_LEAVE_REQUEST_STATUS.WITHDRAWN]: '取り下げ',
    [PAID_LEAVE_REQUEST_STATUS.CANCELLED]: '取り消し',
};
export const PAID_LEAVE_REQUEST_SOURCE = {
    ADVANCE: 'advance',           // 事前の申請
    DAILY_REPORT: 'daily_report', // 本人が日報から
    ADMIN: 'admin',               // 事務・管理者が配置表から本人の代わりに
};
export const PAID_LEAVE_REQUEST_SOURCE_LABEL = {
    [PAID_LEAVE_REQUEST_SOURCE.ADVANCE]: '事前の申請',
    [PAID_LEAVE_REQUEST_SOURCE.DAILY_REPORT]: '日報から',
    [PAID_LEAVE_REQUEST_SOURCE.ADMIN]: '配置表から（代理）',
};
export const PAID_LEAVE_DECISION = { APPROVED: 'approved', REJECTED: 'rejected' };

// === 見積ステータス ===
export const ESTIMATE_STATUS = {
    DRAFT: 'draft',
    PENDING: 'pending',
    APPROVED: 'approved',
    RETURNED: 'returned',
    SUBMITTED: 'submitted',
    ORDERED: 'ordered',
    LOST: 'lost',
};
export const ESTIMATE_STATUS_LABEL = {
    [ESTIMATE_STATUS.DRAFT]:     '下書き',
    [ESTIMATE_STATUS.PENDING]:   '承認依頼',
    [ESTIMATE_STATUS.APPROVED]:  '承認済',
    [ESTIMATE_STATUS.RETURNED]:  '差し戻し',
    [ESTIMATE_STATUS.SUBMITTED]: '提出済',
    [ESTIMATE_STATUS.ORDERED]:   '受注',
    [ESTIMATE_STATUS.LOST]:      '失注',
};
// === 担当者ロール（office_staff.role、DBのCHECK制約と一致させること） ===
export const STAFF_ROLE = {
    ADMIN: 'admin',
    SYSTEM_ADMIN: 'system_admin',
    OFFICE: 'office',
    WORKER: 'worker',
    VIEWER: 'viewer',
};
export const STAFF_ROLE_LABEL = {
    [STAFF_ROLE.ADMIN]:  '業務管理者',
    [STAFF_ROLE.SYSTEM_ADMIN]: 'システム管理者',
    [STAFF_ROLE.OFFICE]: '事務・営業',
    [STAFF_ROLE.WORKER]: '作業員',
    [STAFF_ROLE.VIEWER]: '閲覧者',
};
// 権限区分の選択肢。SYSTEM_ADMIN はシステムアカウント専用のため含めない。
// WORKER（作業員の共通ID）は廃止した。作業員のログインIDは従業員画面の「ID発行」で作業員マスタに紐付けて発行する
// （担当者として作業員ロールのIDを作っても、作業日報・在庫管理では本人を特定できず使えない）。
export const STAFF_ROLE_LIST = [
    STAFF_ROLE.ADMIN,
    STAFF_ROLE.OFFICE,
    STAFF_ROLE.VIEWER,
];
// 管理者権限の判定（業務管理者・システム管理者の両方）。DBの is_admin() と一致させること。
export const isAdminRole = (role) => role === STAFF_ROLE.ADMIN || role === STAFF_ROLE.SYSTEM_ADMIN;
// 管理者画面（AdminApp）に入れるロール。RLS で書き込みを許している admin/office 系と一致させること。
// worker / viewer は作業日報（worker.html）・工程表（schedule.html）を使う。
export const canUseAdminApp = (role) => isAdminRole(role) || role === STAFF_ROLE.OFFICE;
// システム管理者アカウントは画面上の一覧・選択肢に表示しない（権限には影響しない）。
export const isDisplayableStaff = (staff) => staff?.role !== STAFF_ROLE.SYSTEM_ADMIN;
// システム管理者のみ（パスワード変更履歴の閲覧など）。DBの RLS ポリシーと一致させること。
export const isSystemAdminRole = (role) => role === STAFF_ROLE.SYSTEM_ADMIN;

// === ログインの区分（作業日報・在庫アプリの分岐。docs/specs/worker-login.md §4.1）===
export const SESSION_KIND = {
    STAFF: 'staff',                     // 担当者（事務以上）。作業員アプリでは入力画面で作業員を切り替えて代理入力する
    PERSONAL_WORKER: 'personal_worker', // 作業員の個人アカウント。本人に固定
    OTHER: 'other',                     // それ以外（閲覧用の共有アカウント・作業員の共通ID・退職者・どこにも紐付かない）
    UNKNOWN: 'unknown',                 // 初めてのオフライン起動で、まだ誰か分からない。使えない旨を出し、通信が戻ったら判定し直す
};
// currentStaff（office_staff の行）と currentWorker（get_my_worker）から区分を決める。
// 担当者の行があれば担当者を優先する（担当者兼作業員は STAFF。DB の current_staff_role() と同じ）。
// 作業員の共通ID（office_staff の role が worker）は廃止したので、残っていても使えない（OTHER）。
export const getSessionKind = (currentStaff, currentWorker, isIdentityUnknown = false) => {
    if (isIdentityUnknown) return SESSION_KIND.UNKNOWN;
    if (currentStaff) {
        if (canUseAdminApp(currentStaff.role)) return SESSION_KIND.STAFF;
        return SESSION_KIND.OTHER;
    }
    return currentWorker ? SESSION_KIND.PERSONAL_WORKER : SESSION_KIND.OTHER;
};

// === パスワード変更履歴の種別（password_change_logs.kind）===
// DB の CHECK 制約・log_password_change の検証と一致させること。
export const PASSWORD_CHANGE_KIND = {
    RECOVERY: 'recovery',       // メールの再設定リンクから（移行期間のみ）
    SELF: 'self',               // ログイン中の本人による変更
    ADMIN_RESET: 'admin_reset', // 管理者によるリセット（Edge Function が記録）
};
export const PASSWORD_CHANGE_KIND_LABEL = {
    [PASSWORD_CHANGE_KIND.RECOVERY]: '再設定',
    [PASSWORD_CHANGE_KIND.SELF]: '本人変更',
    [PASSWORD_CHANGE_KIND.ADMIN_RESET]: '管理者リセット',
};

// === 画面で起きたエラーの記録の種別（DB の client_errors.kind と揃える） ===
export const CLIENT_ERROR_KIND = {
    CRASH: 'crash',         // 画面が「予期しないエラー」になった
    UNHANDLED: 'unhandled', // どこでも受け止めていないエラー
    HANDLED: 'handled',     // 受け止めて、通知などを出したエラー
};
export const CLIENT_ERROR_KIND_LABEL = {
    [CLIENT_ERROR_KIND.CRASH]: '画面が止まった',
    [CLIENT_ERROR_KIND.UNHANDLED]: '想定外',
    [CLIENT_ERROR_KIND.HANDLED]: '操作の失敗',
};
export const CLIENT_ERROR_SCREEN_LABEL = { admin: '管理', worker: '作業員', inventory: '在庫', schedule: '工程表' };

// === 見積アイテム種別 ===
export const ITEM_TYPE = {
    CATEGORY: 'category',
    ITEM: 'item',
    SUBTOTAL: 'subtotal',
    FIXED: 'fixed',
    COMMENT: 'comment',
};

// === 見積明細センチネル ===
// DBの item_type CHECK制約（category/item/subtotal/fixed）を変えずに行タイプを
// 拡張するための値。item_type:'item' + category_symbol にこの値を入れて表現する
export const ITEM_SENTINEL = {
    COMMENT: '__comment__',
    BLANK: '__blank__',
};

// === 在庫管理 種類 ===
export const INVENTORY_CATEGORY_LIST = [
    '塗料',
    '工具',
    '塗装用品',
    '電動工具',
    '消耗品',
    '機械',
    '車用品',
    '計測、測量',
    'その他',
];

// 種類ごとのバッジ表示色（Tailwindクラス）
export const INVENTORY_CATEGORY_COLOR = {
    '塗料':     'bg-blue-100 text-blue-700',
    '工具':     'bg-amber-100 text-amber-700',
    '塗装用品': 'bg-cyan-100 text-cyan-700',
    '電動工具': 'bg-orange-100 text-orange-700',
    '消耗品':   'bg-green-100 text-green-700',
    '機械':     'bg-purple-100 text-purple-700',
    '車用品':   'bg-rose-100 text-rose-700',
    '計測、測量': 'bg-teal-100 text-teal-700',
    'その他':   'bg-slate-100 text-slate-600',
};

// === 配置表 カラーパレット ===
export const DEFAULT_COLORS = [
    '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7',
    '#DDA0DD', '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9',
    '#F0B27A', '#82E0AA', '#F1948A', '#AED6F1', '#D7BDE2',
    '#5DADE2'
];

// === 仕入先台帳（SupplierLedgerEntries）の区分 ===
// DB の CHECK 制約 supplier_ledger_entry_type_check（20261224000000_supplier_ledger.sql）と同じ値にすること
export const SUPPLIER_LEDGER_ENTRY_TYPE = {
    PURCHASE: '仕入',
    TRANSFER: '振込',
    CASH: '現金',
    BILL: '手形',
    OFFSET: '相殺',
    DISCOUNT: '値引き',
    OTHER: 'その他',
};
export const SUPPLIER_LEDGER_ENTRY_TYPE_LIST = Object.values(SUPPLIER_LEDGER_ENTRY_TYPE);
// 要素（原文のまま持つので、ここは入力候補）
export const SUPPLIER_LEDGER_OUTSOURCE_ELEMENT = '外注費';
export const SUPPLIER_LEDGER_COST_ELEMENT_LIST = ['材料費', '経費', SUPPLIER_LEDGER_OUTSOURCE_ELEMENT, '塗料費用'];

// === 塗料の仕入（docs/specs/paint-from-ledger.md） ===
// 容量の種類・単位は DB の paint_product_packages の CHECK 制約と同じ値にすること
export const PAINT_PACKAGE_KIND = {
    SET: 'セット',
    PAINT: '塗料',
    HARDENER: '硬化剤',
    POWDER: '粉末',
};
export const PAINT_PACKAGE_KIND_LIST = Object.values(PAINT_PACKAGE_KIND);
export const PAINT_SIZE_UNIT = { KG: 'kg', L: 'L', ML: 'mL' };
export const PAINT_SIZE_UNIT_LIST = Object.values(PAINT_SIZE_UNIT);
// 艶と対象外の理由は自由記述。ここは入力候補
export const PAINT_GLOSS_LIST = ['艶有り', '7分艶', '5分艶', '半艶', '3分艶', '艶消し'];
export const PAINT_EXCLUDED_REASON_LIST = [
    '塗料以外', 'シンナー', '運賃・送料', '費用・サービス', '塗板・見本', '道具・見本',
    '添加剤・調色材', 'シーリング材・接着剤', '剥離剤', '金属補修パテ',
];
// 台帳の品名の振り分け状態（DB のビュー paint_item_summaries の status）
export const PAINT_ITEM_STATUS = { UNCLASSIFIED: 'unclassified', LINKED: 'linked', EXCLUDED: 'excluded' };

// === 塗料の標準使用量（docs/specs/paint-usage-rates.md） ===
// 単位・回数・出典の区分は DB の paint_product_usage_rates の CHECK 制約と同じ値にすること
export const PAINT_USAGE_UNIT_LIST = ['kg/㎡', 'g/㎡', 'L/㎡', 'mL/㎡'];
export const PAINT_USAGE_COATS_LIST = ['1回あたり', '合計(1〜2回)', '合計(2回)', '合計(2〜3回)', '合計(3回)'];
export const PAINT_USAGE_SOURCE_KIND = {
    OFFICIAL: '公式',
    OFFICIAL_COPY: '公式資料の写し',
    CALCULATED: '計算',
    SIMILAR: '類似品',
    SECONDARY: '二次',
    IN_HOUSE: '社内',
};
export const PAINT_USAGE_SOURCE_KIND_LIST = Object.values(PAINT_USAGE_SOURCE_KIND);

// === 見積の材料原価（docs/specs/estimate-material-cost.md） ===
// DB の validate_estimate_item_cost() と coating_system_steps の CHECK 制約と同じ値にすること
export const PAINT_USAGE_BASIS = { PER_COAT: '1回あたり', TOTAL: '合計' };
export const PAINT_USAGE_BASIS_LIST = Object.values(PAINT_USAGE_BASIS);
export const ESTIMATE_COST_KIND = { MATERIAL: '材料', OUTSOURCE: '外注' };
export const ESTIMATE_COST_KIND_LIST = Object.values(ESTIMATE_COST_KIND);
export const ESTIMATE_COST_METHOD = { PER_AREA: '㎡あたり', LUMP: '一式' };
export const ESTIMATE_COST_METHOD_LIST = Object.values(ESTIMATE_COST_METHOD);

// === 配置表 スケジュール種別 ===
// 有給・振休（半日を含む 6 種別）は作業員も日報画面から入力する（src/utils/leaveUtils.js）。
// title は DB 関数 save_worker_day_leave / _leave_part と同じ文字列にすること。
export const SCHEDULE_TYPES = [
    { title: '有給', color: '#F59E0B', icon: '🏖️' },
    { title: '有給(午前)', color: '#FBBF24', icon: '🏖️' },
    { title: '有給(午後)', color: '#FBBF24', icon: '🏖️' },
    { title: '休み', color: '#6B7280', icon: '💤' },
    { title: '振休', color: '#6366F1', icon: '🔄' },
    { title: '振休(午前)', color: '#818CF8', icon: '🔄' },
    { title: '振休(午後)', color: '#818CF8', icon: '🔄' },
    { title: '健診', color: '#10B981', icon: '🏥' },
    { title: '会社', color: '#8B5CF6', icon: '🏢' },
    { title: '講習会', color: '#EC4899', icon: '📚' },
    { title: '会議', color: '#0EA5E9', icon: '🗣️' },
    { title: 'CPDS', color: '#14B8A6', icon: '📝' },
    { title: '社員旅行', color: '#65A30D', icon: '🚌' },
];

// === 全社共通の現場 ===
/** 現場一覧の先頭に出す、社内業務用の共通現場 */
export const COMPANY_TASK_PROJECT_NAME = '【会社】社内業務・雑務';
/** 旧来の有給用の共通現場（日報に時間を入れて有給を記録していた）。今は「この日の休み」で配置表に入れるため、作業員画面の現場一覧には出さない */
export const LEGACY_LEAVE_PROJECT_NAMES = ['【会社】有給', '有給', '【有給】'];
