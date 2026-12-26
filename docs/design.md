# システム設計書

**工事原価管理システム**  
最終更新: 2026年7月30日

> 本書はシステム全体の設計・アーキテクチャ・コーディング規約を扱う唯一の設計文書です。
> 機能単位の詳細仕様は [`specs/`](specs/)、利用手順は [`manuals/`](manuals/) を参照してください。
> 過去の実装作業ログは [`archive/`](archive/) にあります（現行仕様の根拠には使用しないこと）。

---

## 目次

1. [システム概要](#1-システム概要)
2. [アプリケーション構成](#2-アプリケーション構成)
3. [データベース設計](#3-データベース設計)
4. [コンポーネント設計](#4-コンポーネント設計)
5. [状態管理とデータフロー](#5-状態管理とデータフロー)
6. [主要ビジネスロジック](#6-主要ビジネスロジック)
7. [外部連携](#7-外部連携)
8. [設計方針とコーディング規約](#8-設計方針とコーディング規約)
9. [クリティカルパス](#9-クリティカルパス)

---

## 1. システム概要

### 目的

建設業の現場における以下の業務を一元管理するWebシステム。

- **現場作業員**: スマートフォン・タブレットからの日報・出退勤入力
- **管理者**: 複数プロジェクトの原価・工数・見積・工程の統合管理
- **閲覧者**: 工程表（アサイン状況）の確認
- **在庫担当**: 塗料・工具などの資材の在庫数の管理

### システム全体構成

```
┌──────────────────────────────────────────────────────────────────┐
│                          ブラウザ (SPA)                           │
│                                                                  │
│  ┌───────────┐  ┌───────────┐  ┌────────────────┐  ┌──────────┐ │
│  │ AdminApp  │  │ WorkerApp │  │ScheduleViewApp │  │Inventory │ │
│  │ (管理者)  │  │ (作業員)  │  │   (工程表)     │  │App(在庫) │ │
│  └─────┬─────┘  └─────┬─────┘  └───────┬────────┘  └────┬─────┘ │
│        │               │                │                │       │
│  ┌─────▼───────────────▼────────────────▼────────────────▼─────┐ │
│  │        AuthProvider (useAuth) — Supabase Auth セッション     │ │
│  │        ※ ScheduleViewApp は共有キー付きURLならログイン不要   │ │
│  └─────────────────────────────┬───────────────────────────────┘ │
│  ┌─────────────────────────────▼───────────────────────────────┐ │
│  │                     src/lib/supabase.js                     │ │
│  └─────────────────────────────┬───────────────────────────────┘ │
└────────────────────────────────┼─────────────────────────────────┘
                                 │ HTTPS (REST / Auth / Functions)
                       ┌─────────▼─────────┐
                       │     Supabase      │
                       │   PostgreSQL      │
                       │   + Auth (RLS)    │
                       │   + Storage       │
                       │   + Edge Functions│
                       └───────────────────┘
```

### 画面切替

`App.jsx` が URL クエリパラメータ `?mode=` と `location.pathname` を読み取り、表示するアプリを切り替える。
PWA として独立インストールできるよう、`worker.html` / `inventory.html` / `schedule.html` の専用エントリーポイントも用意している（マニフェスト・アイコンを個別に持たせるため）。`/?mode=schedule` で開くと `schedule.html` へ転送する（クエリの `key` などは引き継ぐ）。

| URL | 表示アプリ | 認証 | 主な利用者 |
|-----|-----------|------|----------|
| `/` | AdminApp | 要 | 管理者・事務 |
| `/?mode=worker`, `/worker.html` | WorkerApp | 要 | 現場作業員・職長 |
| `/?mode=schedule`, `/schedule.html` | ScheduleViewApp | 要（共有キー付きURLなら不要） | 閲覧専用ユーザー |
| `/?mode=inventory`, `/inventory.html` | InventoryApp | 要 | 在庫担当 |

権限・ロール設計の詳細は [`specs/security-permissions.md`](specs/security-permissions.md) を参照。

---

## 2. アプリケーション構成

### AdminApp タブ構成

ログイン直後はトップページ（`HomeLanding.jsx`。タイルのメニュー。在庫管理アプリへのリンクも含む）を出し、タイルを選ぶと次のタブに入る（`?tab=` 付きで開いたときはトップページを飛ばす）。

```
AdminApp
├── 現場管理（ホーム）
│   ├── 工事一覧／見積／完了 のサブホーム（カンバン・リスト・コンパクトの表示切替。components/dashboard/）
│   └── 工事を開くと工事詳細 (MasterTab) に切り替わる
│       ├── 工事基本設定（工種・目標工数・金額・工期設定）
│       ├── 管理シート (DashboardTab。原価サマリー)
│       └── 実績入力 (InputTab)
│           ├── 工種タスク別作業記録（日報の更新・削除は RPC `admin_update_task_record` / `admin_delete_task_record`。承認申請も同期する）
│           └── 協力業者記録
├── 配置表 (AssignmentChartTab)
│   ├── ガントチャート形式アサイン管理
│   └── 現場名の右に「人工」列（消化人工/目標人工。日付見出しを押すとその日時点に切替。目標はセルをクリックして入力。下記「人工の表示」参照。Excel出力にも載る）
├── 日報 (DailyReportTab)
│   └── 従業員別の就労日報出力（PDF/Excel）と、各作業員の日報編集画面へのリンク（残業・作業手当の承認は作業員画面で職長が行う。現場管理者の残業は現場管理者 1 番目が承認する）
├── 見積 (EstimateList ⇄ EstimateEditor)
│   ├── 見積一覧・検索・複製
│   ├── 見積書作成（明細・小計・諸経費）
│   ├── PDF出力 / Excel取込
│   └── ゴミ箱（削除後30日以内は復元可）
├── 従業員 (WorkersTab)
│   ├── 作業員マスタ
│   └── 資格情報
├── 協力業者 (SubcontractorsTab)
│   └── 下請け会社マスタ（SubcontractorMasterSection。現場ごとの契約は InputTab の SubcontractContractsPanel）
├── データベース (DatabaseTab)
│   ├── 塗料データベース (PaintDatabaseTab。塗料製品・仕入の品名・塗装仕様・マスタ管理。仕入先台帳とは品名で結び付く。docs/specs/paint-from-ledger.md)
│   └── 仕入先台帳 (SupplierLedgerTab。元のシステムの仕入明細表・仕入先台帳を写したもの。docs/specs/supplier-ledger.md)
└── 設定 (SystemSettingsTab)
    ├── 基本設定（人工単価・見積の1人工あたりの単価）
    ├── 休日設定 (HolidayCalendar)
    ├── 資格管理
    ├── 顧客情報 (CustomerSettings)
    ├── 担当者 (StaffSettings / ログインID発行・リセットは manage-staff-login Edge Function)
    ├── 自社情報（社印・代表印）
    ├── LINE WORKS (LineWorksSettings)
    ├── 配置表共有 (ScheduleShareSettings)
    └── パスワード変更履歴（システム管理者のみ。PasswordChangeLogs）
```

### WorkerApp 機能

- Supabase Auth によるログインID＋パスワードログイン（`LoginScreen`。移行期間中はメールアドレスも可。[`specs/login-id.md`](specs/login-id.md)）
- プロジェクト選択（施工中のみ表示）。選んだ現場の「消化人工 / 目標人工」を全員に表示する
- 工種タスク別の作業時間・内容入力
- この日の休み（有給・振休。終日／午前／午後）の入力（`components/worker/DayLeaveSection.jsx`）。現場選択の上に置き、現場を選ばなくても入れられる
  - 配置表（`Assignments`）の「現場なし」行として RPC `save_worker_day_leave` で保存する（日報の送信とは別。オンライン時のみ）。配置表の現場の行は残したまま休みの行を足す
  - 振休は振替元（休業日に日報がある日）が必須。1 つの振替元は合計 1 日分まで（`Assignments.substitute_for_date`）。配置表から事務が入れる振休は振替元なしでよい
  - 休みと作業実績が食い違う（終日休に作業時間、午前休に 12:00 より前の作業、午後休に 13:00 より後の作業）ときは警告だけ出す（`utils/leaveUtils.js`）
  - 旧来の「【会社】有給」などの有給用の共通現場は現場一覧に出さない（過去分は入力済み現場のチップから開ける）
  - 就労日報（Excel/PDF）では、作業実績のある日の半日休を最初の空いている現場欄に出し、3 つとも埋まっていれば現場③の作業内容に添える（`utils/reportDayOffUtils.js`）
  - 振休の振替元は、休みの区分を出した現場欄の「作業内容」に「振替元 11/8(日)」と出す（半日の振休が 2 つなら「振替元(午前) …」のように時間帯を添える。現場③に添える場合は【振休(午後) 振替元 11/8(日)】）。配置表から入れた振替元なしの振休は出さない
- 協力業者作業記録の追加
- 残業・作業手当の申請（条件内の早出は申請不要。条件外の早出は残業に合算して申請。`docs/specs/early-overtime-travel.md`）。承認は作業員画面で現場の職長が行う。工事基本設定で現場管理者（4 枠）を入れた現場は、管理者の残業だけを管理者 1 番目が承認する（`docs/specs/site-manager-overtime-approval.md`）
- 遠方の現場（工事基本設定に片道の移動時間がある現場）が現場①の日は、会社出発時間を入力する（`WorkerDailyDepartures`。原則は会社を出た時刻。直行の日でも早出になる場合は、例外として出発した時刻を入れる）
- 承認された残業・作業手当のお知らせ（本人が「確認した」を押すまで画面上部に表示。`lib/approvalNotices.js`）
- 配置表（工程表）の参照
- オフラインキャッシュ（`utils/offlineCache.js`）による通信断時の入力保持

### 人工の表示（配置表・作業員画面）

- 表示は「消化人工/目標人工」（`utils/ninkuDisplay.js` の `formatNinkuRatio`）。
  - 消化人工は小数第1位まで（端数がなければ整数）。
  - 目標人工は管理シート（工種の目標時間）とは**別管理**。配置表の人工セルをクリックしてその場で入力する（0以上の整数、空欄で未設定。Enter/フォーカス外しで保存、Escで取り消し）。`Projects.assignment_target_ninku` に保存し、更新できるのは管理者・事務だけ（Projects の RLS）。
  - 目標未設定で消化があれば「12/－」、どちらも無ければ空欄。
- 消化人工は本来は日報から求めるが、日報の運用開始までの仮の算出として、配置表（`Assignments`）の**基準日（既定は今日。当日を含む）まで**の配置から求める（DB関数 `get_project_ninku_summary`、マイグレーション `20261109000000_project_ninku_summary.sql`）。
  - 作業員区分に関係なく、現場に配置された人を数える。
  - 1人が同じ日に複数の現場にいるときは現場数で均等に分ける（2現場なら 0.5 人工ずつ）。
  - 有給などの予定（現場なし）は数えない。土日・祝日・休工日でも配置があれば数える。
- 配置表では基準日を切り替えられる（作業員画面は常に今日）。
  - 日付が表示されているセル（上の日付見出しと「作業員名」の行の日付）を押すと、その日（過去・将来どちらも可）が基準日になり、その日までの配置で消化人工を求める。キーボードでも Enter/Space で切り替えられる。
  - 基準日は記憶しない。配置表を開くたびに今日から始まる。表示期間を移動しても基準日は変えない。
  - 人工列の見出しに「11/12時点」を出し、基準日の日付見出しに橙の下線を付ける。今日以外のときは見出しを橙にして「今日に戻す」ボタンを出す。
- 集計はバーに出す現場（作業員画面は選んだ1現場）に絞って取得する。配置の追加・削除・移動と他の人の編集（realtime）、基準日の切り替えのときだけ取り直し、表示期間の移動では取り直さない。取得に失敗したらトーストで知らせ、配置表の見出しに「!」を付ける。Excel出力は画面の基準日時点で出力時に取り直し、人工列の見出しを「人工（11/12時点）」にする。
- 日報ベースに切り替えるときは、DB関数と `fetchProjectNinkuSummary` の中身だけを差し替える。
- 工程表閲覧（ScheduleViewApp）には表示しない。

### InventoryApp 機能

- 資材カテゴリ（塗料・工具・塗装用品など）別の在庫一覧
- 在庫数の増減（一覧の +/- ボタン等で数量を直接書き換える。入出庫の履歴は持たない）
- ログイン必須（閲覧用の共有アカウント・退職者など、作業員にも事務にも紐付かないログインは使えない）

---

## 3. データベース設計

### テーブル一覧

```
Supabase (PostgreSQL)
│
├── Projects               # プロジェクト（工事案件）
├── ProjectTasks           # 工種タスクマスタ
├── TaskRecords            # 日報（作業員ごとの工数記録）
├── SubcontractorRecords   # 協力業者記録
├── Subcontractors         # 下請け会社マスタ（docs/specs/subcontractors.md）
├── SubcontractContracts   # 現場×会社の契約（常用/請負）
├── Assignments            # 配置（アサイン）情報
├── ProjectSuspensions     # 工事中断期間
│
├── Workers                # 作業員マスタ
├── WorkerCertifications   # 作業員保有資格
│
├── Customers              # 顧客情報
├── office_staff           # 担当者（事務・営業）
├── CertificationNames     # 資格名マスタ
│
├── estimates              # 見積書ヘッダー（deleted_at によるソフト削除）
├── estimate_items         # 見積書明細
├── estimate_item_costs    # 明細ごとの材料原価（社内用。管理者・事務だけが読める。docs/specs/estimate-material-cost.md）
│
├── SupplierLedgerEntries  # 仕入先台帳（仕入・支払の行。工事CD＝Projects.project_code の現場にトリガーで紐付く）
├── paint_products         # 塗料製品。paint_product_packages（容量）→ paint_item_aliases（台帳の品名の辞書）で SupplierLedgerEntries と結び付く。標準使用量は paint_product_usage_rates（条件ごとに 1 行。docs/specs/paint-usage-rates.md）
├── PurchaseRecords        # 旧仕入帳（画面なし・データだけ残す。project_id で現場に紐付け。NULL は未紐付け、現場を消すと NULL に戻る）
├── InventoryItems         # 資材在庫マスタ
├── Warehouses             # 倉庫・保管場所
├── workers_directory      # 作業員名簿ビュー（在庫アプリ等の参照用）
│
├── client_errors          # 画面で起きたエラーの記録（90 日で消える。読めるのはシステム管理者だけ。docs/specs/client-errors.md）
└── system_settings        # システム共通設定（id=1 固定）
```

正確なDDLは [`specs/database.md`](specs/database.md) および `supabase/migrations/` を参照（マイグレーションが最終的な正）。

### 主要テーブル定義

#### Projects（プロジェクト）

| カラム | 型 | 説明 |
|--------|-----|------|
| id | int8 (PK) | 自動採番 |
| name | text | 工事名 |
| status | text | `見積` / `予定` / `施工中` / `完了` |
| sort_order | int4 | 表示順（ドラッグ並び替え用） |
| estimatedAmount | numeric | 見積金額 |
| created_at | timestamptz | 作成日時 |

#### ProjectTasks（工種タスク）

| カラム | 型 | 説明 |
|--------|-----|------|
| id | int8 (PK) | |
| project_id | int8 (FK → Projects) | |
| task | text | 工種名 |
| target | numeric | 目標工数（人工） |
| amount | numeric | 予算金額 |
| start_date | date | 開始予定日 |
| end_date | date | 完了予定日 |
| sort_order | int4 | 並び順 |

#### TaskRecords（日報）

| カラム | 型 | 説明 |
|--------|-----|------|
| id | int8 (PK) | |
| project_id | int8 (FK) | |
| project_task_id | int8 (FK → ProjectTasks) | |
| worker_name | text | 作業員名（Workers の id ではなく名前で持つ） |
| date | date | 作業日 |
| hours | numeric | 作業時間 |
| overtime_hours | numeric | 時間外の合計（早出 + 残業） |
| early_overtime_hours | numeric | 時間外のうち承認不要の早出。DB のトリガーが開始・終了時刻と現場の作業開始可能時刻から求める。承認が要る時間外 = overtime_hours − early_overtime_hours |
| early_unapproved_hours | numeric | 時間外のうち承認が要る早出（08:00 より前で条件外の分）。DB のトリガーが求める |

#### WorkerDailyDepartures（会社出発時間）

作業員×日付で 1 行。遠方の現場の早出（会社を出てから現場①で作業を始めるまで）。書き込みは DB 関数 `save_daily_report`（作業員画面）と `save_worker_departure`（管理画面）だけ。

| カラム | 型 | 説明 |
|--------|-----|------|
| worker_name / date | text / date (PK) | |
| project_id | int8 (FK → Projects) | 出発先の現場（現場①） |
| departure_time | time | 会社を出た時刻 |
| travel_hours | numeric | 出発から現場①での作業開始まで（休憩を除く）。労働時間・人工と、現場の原価「移動（早出）」に入る。DB が求める |
| early_ok_hours / early_unapproved_hours | numeric | 移動のうち 08:00 より前の分を、出発の目安以降（承認不要）と目安より前（承認が要る）に分けたもの。DB が求める |
| updated_at | timestamptz | 版（楽観ロック） |
| work_content | text | 作業内容メモ |
| created_at | timestamptz | |

#### estimates（見積書）

| カラム | 型 | 説明 |
|--------|-----|------|
| id | int8 (PK) | |
| estimate_number | text | 見積番号 |
| title | text | 件名 |
| customer_id | int8 (FK → Customers) | |
| issue_date | date | 発行日 |
| valid_until | date | 有効期限 |
| status | text | 下記「見積ステータス」参照（`ESTIMATE_STATUS`） |
| total_with_tax | numeric | 合計金額（税込） |
| tax_rate | numeric | 消費税率 |
| staff_id | int8 (FK → office_staff) | 担当者（作成者の判定もこれで行う） |
| approver_staff_id | int8 (FK → office_staff) | 承認を依頼された担当者 |
| approved_by / approved_at | text / timestamptz | 承認者・承認日時 |
| created_by | int8 (FK → Workers) | 現在はアプリから使っていない |
| deleted_at | timestamptz | ソフト削除日時（NULL = 有効） |

##### 見積ステータス

`src/utils/constants.js` の `ESTIMATE_STATUS` / `ESTIMATE_STATUS_LABEL` が正。

| 値 | 表示ラベル |
|----|-----------|
| `draft` | 下書き |
| `pending` | 承認依頼 |
| `approved` | 承認済 |
| `returned` | 差し戻し |
| `submitted` | 提出済 |
| `ordered` | 受注 |
| `lost` | 失注 |

##### ソフト削除とゴミ箱

`deleteEstimate()` は行を物理削除せず `deleted_at` を設定する。一覧取得は `.is('deleted_at', null)` で除外し、
ゴミ箱画面は削除から30日以内のものだけを表示する。復元は `restore_estimate` RPC 経由
（`supabase/migrations/20260715232753_add_estimate_restore.sql`）。

#### estimate_items（見積明細）

| カラム | 型 | 説明 |
|--------|-----|------|
| id | int8 (PK) | |
| estimate_id | int8 (FK → estimates) | |
| item_type | text | `category` / `item` / `subtotal` / `fixed` / `comment` |
| name | text | 項目名 |
| quantity | numeric | 数量 |
| unit | text | 単位 |
| unit_price | numeric | 単価 |
| amount | numeric | 金額 |
| sort_order | int4 | 行順 |

#### system_settings（システム設定）

id=1 の単一レコードで管理。

| カラム | 型 | 説明 |
|--------|-----|------|
| hourly_wage | int4 | 旧・人工単価。使わない。`cost_settings.hourly_wage` に移した（管理者・事務だけが読める。列は `20261227010000` で消す）|
| company_name | text | 自社名 |
| company_address | text | 自社住所 |
| company_tel | text | 自社電話番号 |
| stamp_company_url | text | 社印画像URL（Supabase Storage）|
| stamp_representative_url | text | 代表印画像URL |

---

## 4. コンポーネント設計

### コンポーネント階層

```
App.jsx  ─ ErrorBoundary → AuthProvider → 各アプリ
│
├── AdminApp.jsx
│   ├── dashboard/ (DashboardViewSwitcher, ProjectListView, ProjectCompactView)  ← 現場管理（ホーム）
│   ├── MasterTab        （工事詳細）
│   │   ├── DashboardTab （管理シート）
│   │   └── InputTab     （実績入力）
│   ├── WorkersTab       → WorkerEditModal / WorkerDetailsModal
│   ├── SubcontractorsTab → SubcontractorMasterSection
│   ├── DailyReportTab   （従業員別の就労日報出力）
│   ├── AssignmentChartTab
│   │   └── assignment/ (ProjectBarRow, WorkerRow, AssignmentPopup,
│   │                    EditColorPopup, EditHolidayPopup)
│   ├── EstimateList ⇄ estimate-editor/EstimateEditor（見積タブで一覧と編集を切り替える。どちらも EstimatePDF を使う）
│   │   └── estimate/ (EstimateApprovalModal, EstimateSubmitModal,
│   │                  EstimateLostReasonModal, CustomerResolveModal,
│   │                  ImportItemsModal)
│   ├── DatabaseTab
│   │   ├── paint/PaintDatabaseTab
│   │   └── SupplierLedgerTab
│   └── SystemSettingsTab
│       ├── HolidayCalendar
│       ├── CustomerSettings
│       ├── StaffSettings
│       └── settings/ (CertificationManager, CompanyInfoSettings, LineWorksSettings,
│                      ScheduleShareSettings, PasswordChangeLogs, EarlyRuleStartDateSetting)
│
├── WorkerApp.jsx
│   └── worker/ （日報の各欄。一覧は specs/worker-daily-report-refactor.md §5.3）
│       ├── WorkerHeader, StaffWorkerSwitcher, DateNavigator, NextAssignmentCard, BreakSettingsPanel, DailySummaryCard
│       ├── ProjectSelector, DepartureCard, TaskCard → TimeSlotRow, OvertimeReasonCard, SubcontractorSection, SubmitFooter
│       └── WorkerAssignmentView（配置表）など
│
├── ScheduleViewApp.jsx
│
├── InventoryApp.jsx
│
└── auth/ (LoginScreen, ResetPasswordScreen)  ← 未認証時に表示
```

### 共通コンポーネント

| コンポーネント | 役割 |
|---------------|------|
| `Toast.jsx` | トースト通知（Context + Hook: `useToast()`）。位置は `App.jsx` が画面ごとに `ToastProvider` の `position` で決める（作業員・在庫は上部、管理は右下）。エラーは自動で消さない、`role="alert"`／`status` で読み上げる、閉じるボタンは 44px |
| `Modal.jsx` | ダイアログの土台。開いたときと閉じたときのフォーカス、Tab をダイアログの中だけで回すこと、Esc（重なっているときはいちばん上だけ）、背景のクリックをそろえる。新しいダイアログは必ずこれで作る（見た目は `overlayClassName` と `className` で決める）。保存中など閉じさせないときは `onClose` を渡さない。使っていないのは、見積エディタの全画面表示（PDFプレビュー・明細シート）と `PriceAdjustDialog.jsx`（独自に同じ動きを持つ）、メニューや小さなポップアップ |
| `SaveStatus.jsx` | 保存ボタンの横の「保存中…」「保存していない変更があります」「保存しました HH:MM」。設定の各画面・法定福利費と安全費の設定・見積エディタで使う。欄を離れたときに保存する画面（工事基本設定など）には付けていない。作業員の日報は「送信」なので `SubmitStatusBadge.jsx` を使う |
| `ConfirmProvider.jsx` | 確認・入力ダイアログの Provider（Hook: `useConfirm()` → `{ confirm, prompt }`） |
| `ConfirmModal.jsx` | 確認ダイアログの表示部（通常は `useConfirm()` 経由で利用）。危険な操作（`danger`）では「キャンセル」を選んだ状態で開き、`primary` では確定ボタンを選んだ状態で開く |
| `PromptModal.jsx` | 文字列入力ダイアログの表示部（`window.prompt` の代替） |
| `hooks/useUnsavedGuard.jsx` | 保存していない入力の確認。入力のある画面は `useUnsavedGuard({ label, isDirty, isSaving, onDiscard })` で登録し、移動する側は `useConfirmLeave()` で確かめてから移る。ブラウザを閉じるときの警告もここで出す。登録しているのは、見積エディタ・法定福利費と安全費の設定・設定タブの基本設定／早出の適用開始日／自社情報／LINE WORKS。作業員画面は自動保存と下書きがあるので使わない。入力のあるダイアログ（従業員・仕入先台帳・塗料製品・塗装仕様・在庫・日報の出力の出発時間・見積の差し戻しと失注の理由）は、同じファイルの `useDiscardConfirm()` で、書きかけのまま閉じてよいか確かめる |
| `IconButton.jsx` | `aria-label` / `title` を強制するアイコンボタン（現在使っているのは `HelpPanel.jsx` だけ。ほかのアイコンボタンは `<button>` に直接 `aria-label` / `title` を付けている） |
| `ErrorBoundary.jsx` | 未捕捉エラーの捕捉（白画面防止） |
| `ProjectExcelImportModal.jsx` | 現場管理タブの Excel 取り込み（現場と見積の下書きを作る）の確認モーダル |
| `ExportReportModal.jsx` | 報告書エクスポート設定モーダル |
| `WorkerEditModal.jsx` | 作業員編集フォームモーダル |
| `WorkerDetailsModal.jsx` | 作業員詳細・資格情報の表示 |
| `HolidayCalendar.jsx` | 休日・スケジュール種別カレンダー管理 |

---

## 5. 状態管理とデータフロー

### データ取得の仕組み

グローバルなState管理ライブラリは使用せず、React標準の `useState` + `useCallback` によるカスタムフックでSupabaseからデータを取得・管理する。

```
AdminApp.jsx
    │
    ├── useSupabaseData()     ← 主要マスタデータ一括取得
    │   ├── workers（作業員 + 資格）
    │   ├── customers（顧客）
    │   ├── projects（プロジェクト + タスク + 記録）
    │   ├── hourlyWage（人工単価）
    │   └── fetchAllData()    ← 再フェッチトリガー
    │
    ├── useProjects()         ← プロジェクトCRUD
    │   ├── addProject()
    │   ├── editProject()
    │   ├── deleteProject()
    │   └── reorderProjects()
    │
    └── useWorkers()          ← 作業員CRUD
        ├── addWorker()
        ├── editWorker()
        └── deleteWorker()
```

### フック一覧

| フック | 役割 |
|--------|------|
| `useSupabaseData.js` | マスタデータ一括取得（中心的なフック） |
| `useProjects.js` | プロジェクトCRUD・並び替え |
| `useWorkers.js` | 作業員CRUD |
| `useAuth.jsx` | Supabase Auth セッション・ロール判定（`AuthProvider` / `useAuth()`） |
| `useDashboardStats.js` | ダッシュボードの原価・利益集計 |
| `useAssignmentState.js` | 配置表の編集状態管理 |
| `useProjectNinku.js` | 現場ごとの消化人工・目標人工の取得（DB関数 `get_project_ninku_summary`）と目標人工の保存 |
| `useWorkerAssignments.js` | 作業員別アサインの取得 |
| `useWorkerLeave.js` | 日報画面の有給・振休の取得・保存と振替元の候補（関数のみ。RPC `save_worker_day_leave` / `get_substitute_holiday_candidates`） |
| `useInventory.js` | 在庫アイテム・倉庫の取得と在庫数の更新（入出庫の履歴は持たない） |

### サービス層（フック外のDB操作）

| ファイル | 役割 |
|---------|------|
| `supabaseEstimates.js` | 見積ヘッダー・明細のCRUD、ソフト削除・復元 |
| `lib/overtimeApprovals.js` | 残業申請の取得・承認 |
| `lib/approvalNotices.js` | 承認のお知らせ（未確認の取得・確認済みの記録） |
| `lib/workAllowanceApprovals.js` | 作業手当申請の取得・承認 |
| `utils/offlineCache.js` | オフライン時の入力データ退避（localStorage） |
| `estimate-editor/estimateDraftV2.js` | 見積エディタの下書き自動保存 |

### データフロー（日報入力の例）

```
WorkerApp
  ↓ (1) プロジェクト・タスク選択
useSupabaseData → Supabase（Projects, ProjectTasks を取得）
  ↓ (2) 工数・時間入力
WorkerApp ローカルstate（draft）
  ↓ (3) 保存ボタン
TaskRecords テーブルへ INSERT/UPSERT
  ↓ (4) fetchAllData() 呼び出し
useSupabaseData → Supabase（再フェッチ）
  ↓ (5) Props経由でUIに反映
```

### 未保存変更ガード（estimate-editor/EstimateEditor.jsx）

```javascript
const isDirty = useRef(false);     // 変更フラグ（re-render不要のためuseRef）
const isInitialized = useRef(false); // 初期ロード完了フラグ

// データ変更時
useEffect(() => {
    if (!isInitialized.current) return;
    isDirty.current = true;
}, [header, items]);

// ブラウザ離脱時
window.addEventListener('beforeunload', (e) => {
    if (isDirty.current) e.preventDefault();
});

// アプリ内ナビゲーション時
<button onClick={() => isDirty.current ? setShowLeaveConfirm(true) : onBack()} />
```

---

## 6. 主要ビジネスロジック

### 人工（にんく）・労働時間の計算

`src/utils/workTimeUtils.ts` にて計算。季節の判定は `getSeasonConfig(dateStr)` に集約している（人工の換算・労働時間の計算・作業員画面の定時表示はすべてここを使う）。

**季節区分**（`SEASON_RULES`。就業規則の変更ごとに先頭へ規則を足す）

| 適用期間 | 夏季 | 冬季 |
|---|---|---|
| 2026-11-01 以降 | 3月〜11月 | 12月〜2月 |
| 2026-10-31 以前 | 3月〜10月 | 11月〜2月 |

- 規則が変わる前の日報を編集し直しても、当時の規則の季節で計算する。
- 日付は `"YYYY-MM-DD"` の文字列から年月日を読む（タイムゾーンに依存しない）。日付が無い・読めないときは夏季。

| 季節 | 定時 | 休憩 | 定時実働 |
|---|---|---|---|
| 夏季 | 08:00〜17:30 | 10:00〜10:30 / 12:00〜13:00 / 15:00〜15:30（計120分） | 7.5時間 |
| 冬季 | 08:00〜17:00 | 10:00〜10:15 / 12:00〜13:00 / 15:00〜15:15（計90分） | 7.5時間 |

- **1人工** = その日の季節の定時実働（夏季・冬季とも 7.5時間）
- **人工数** = 実労働時間 ÷ 7.5（`calculateNinkuExact`）。複数の日報は丸めずに足してから小数第1位に丸める（`roundNinku`）
- **実労働時間** = 終了 − 開始 − 勤務時間帯と重なる休憩
- **時間外** = 早出（定時開始 08:00 より前）+ 残業（定時終了後。夏季 17:30・冬季 17:00。日をまたいだ分を含む）
- **早出**の承認の要否は、現場の早出の条件（工事基本設定）で決まる（`docs/specs/early-overtime-travel.md`。適用開始日 `system_settings.early_rule_start_date` 以降の日報だけ）:
  - 作業開始可能時刻（`Projects.work_start_allowed_time`）から 08:00 までの作業は承認不要。それより前と、作業開始可能時刻の無い現場の 08:00 より前は承認が必要
  - 遠方の現場（`Projects.travel_minutes`）は、会社出発時間から現場①の作業開始までを労働時間・人工に入れる。08:00 より前の分のうち、出発の目安（（作業開始可能時刻、無ければ 08:00）− 移動時間 を 15 分単位に切り下げた時刻）以降は承認不要、目安より前は承認が必要。工事基本設定で実際の出発時間（`Projects.actual_departure_time`）を入れた現場は、目安の代わりにその時刻を基準にする
  - 適用開始日より前の日報と、適用開始日が未設定の間は、08:00 より前はすべて承認不要
- **残業**（終業後）と承認が必要な早出は、職長の承認が必要（`OvertimeApprovals` に合算して起票。`requested_early_hours` にうち早出を持つ）
  - 現場管理者（`Projects.site_manager_1〜4_worker_id`）を入れた現場では、管理者 1〜4 番目の人の申請は管理者 1 番目が承認し、職長は承認できない（1 番目の人は自己承認）。それ以外の人の申請は職長が承認する。事務・管理者はどちらも承認できる。振り分けは承認する時点の設定で、申請者名（`worker_name`）で決まる（`docs/specs/site-manager-overtime-approval.md`）
- 承認申請（`OvertimeApprovals` / `WorkAllowanceApprovals`、作業員×日付×現場で 1 行）は、日報を書き換える DB 関数が同じトランザクションで日報に合わせる。作業員画面は `save_daily_report`、管理画面の「実績入力」は `admin_update_task_record` / `admin_delete_task_record`（office・admin のみ。マイグレーション `20261210000000_admin_task_record_rpcs.sql`）。
  - 時間外の申請は `_sync_overtime_approval_from_records`（保存済みの日報と出発時間から承認が要る時間と早出の内訳を求める）で合わせる。実績入力で日付・作業員を変えると、変更前と変更後の両方で合わせる。申請が要らなくなれば消え、承認済みでも時間が変われば承認待ちに戻る。移した先には新しく承認待ちが立つ（承認は引き継がない）。作業項目だけ変えると作業手当の作業項目名が変わる。
  - 承認が要る時間が変わらないとき（時間数・備考だけの変更など）は時間外の申請に触れない（版を進めない）。作業手当の無い行の変更では作業手当の申請に触れない。
  - `save_daily_report` は同期に失敗しても日報を保存するが、実績入力は日報ごと取り消して画面を元に戻す。
  - DB の回帰テスト: `python scripts/test-admin-task-record-db.py --port 55432`（localhost の別クラスタに使い捨ての DB を作る）。
- 作業員は日ごとに休憩の長さを縮められる（`WorkerDailyBreakSettings`。休憩の時刻は動かさない）。日報を送るたびに保存され、保存が無い日はその季節の標準の長さを使う。
  - 規則の変更で季節が変わった日（2026年11月）に旧規則の季節の標準の長さ（15分・60分・15分）が残っていれば、新しい季節の標準の長さに読み替える（`resolveSavedBreakDurations`）。
- 保存済みの日報（`TaskRecords.hours` / `overtime_hours`）は保存時の値のまま。季節の規則を変えても自動では計算し直さず、作業員画面で編集して保存し直したときに計算し直す。
- 早出（`TaskRecords.early_overtime_hours` / `early_unapproved_hours`）は DB のトリガーが開始・終了時刻と時間外の合計、現場の作業開始可能時刻から求める（季節によらず 08:00 より前の分。マイグレーション `20261105040000_compute_early_overtime_in_db.sql` と `20261130000000_early_overtime_conditions.sql`）。現場の条件を後から変えたときは、工事基本設定で確認のうえ `recalc_project_early_overtime` で計算し直す（承認済みの申請は変えない）。
- 会社出発からの移動（`WorkerDailyDepartures.travel_hours`）は、現場の人工・労務費と予測損益に入れるが、工種の実績・進捗率には入れない（損益画面では工種の一覧の最後に「移動（早出）」の行として出す）。
- **労務費の損益**は時間 × 人工単価（円/時間）で求める（`utils/projectUtils.js` の `calcPredictedProfitLoss`）。

### 原価集計（DashboardTab / useDashboardStats）

計算の本体は `src/utils/projectUtils.js` の `summarizeTaskCosts`（管理画面と作業員画面で共通）。金額は「目標時間との差 × 人工単価（円/時間。`cost_settings`）」で出す予測損益で、見積金額から原価を引く形ではない。

```
工種ごと（ProjectTasks）
  目標時間   = target_hours（工事設定で見積金額を入れると 見積金額 ÷ 人工単価 を丸めた値が入る）
  実績時間   = その工種の日報（TaskRecords.hours）の合計
  予測着地   = 実績時間 ÷ (進捗率 / 100)          … 進捗0%のときは 0
  予測損益   = (目標時間 − 予測着地) × 人工単価    … 進捗0%のときは 0
  工数差異   = 進捗率 − (実績時間 ÷ 目標時間 × 100) … −5 未満は危険、0 未満は注意

現場全体
  協力業者費 = Σ(請負期間外の SubcontractorRecords の worker_count × unit_price) + Σ(請負契約の contract_amount)
              （契約形態と日付判定は docs/specs/subcontractors.md §4。契約を渡さない従来の呼び出しは全記録を常用として計上）
  予測損益   = Σ工種の予測損益 − 協力業者費
  全体進捗   = Σ(進捗率 × 目標時間) ÷ Σ目標時間
```

- 購買費（仕入先台帳 `SupplierLedgerEntries`・旧仕入帳 `PurchaseRecords`）は予測損益の計算に入れていない（下の「粗利」には仕入先台帳を入れる）。
- 見積金額（`ProjectTasks.estimated_amount`）は管理シートに表示するだけで、損益の計算には使わない。
- 完了した現場は明細（工種・日報）を読まず、DB の `get_project_cost_summaries`（事務・管理者だけが呼べる）が返す工種ごとの実績・協力業者費・移動時間を、同じ計算式に通す。開くと明細を読む。集計を取れない現場は「未集計」と表示する（`predictedProfitLoss: null`）。
- 完了した現場は、進捗の入力にかかわらず各工種の進捗を 100% とみなす（`effectiveProgress`。予測損益 = (目標時間 − 実績時間) × 人工単価 − 協力業者費 − 移動の労務費）。DB に入っている進捗率は変えない。
  - 日報の実績が無い工種は、目標がまるごと黒字に見えるので損益に入れない（`isUnreportedItem`。管理シートでは「日報なし」、工数差異は「-」）。協力業者だけで施工した工種も同じ扱いで、協力業者費だけを引く。
  - 日報の実績・協力業者費・移動の時間がどれも無い現場は「未集計」にする（`isCompletedWithoutCosts`）。
- 作業員画面の職長ダッシュボードは金額を出さない。`summarizeForemanProgress` が次の 2 つを出す（目標時間が無い現場は「―」。移動（早出）と協力業者の人工は含まない）。
  - 工数差異 = 全体進捗 − (実績時間 ÷ 目標時間 × 100)
  - 残り人工 = (目標時間 − 実績時間) ÷ 7.5（マイナスは「目標を超えた人工」と表示する）
- 人工の表示は、実績は日報ごとの日付の季節で換算して足し、目標は日付を持たないので夏季（7.5時間）で換算する。

### 粗利（GrossProfitPanel）

管理シートに出す「契約金額 − これまでの原価」（税抜）。目標工数との差である予測損益とは別のもの。計算は `src/utils/grossProfit.js`。

```
粗利   = 契約金額（Projects.contract_amount） − 原価
原価   = 労務費 + 協力業者費 + 材料費・経費
  労務費       = (日報の実績 + 移動) × 人工単価
  協力業者費   = 原価集計と同じ。0 円のときだけ、仕入先台帳の「外注費」を使う（二重に数えないため）
  材料費・経費 = 現場に紐付いた仕入先台帳の「仕入」の税抜金額（外注費を除く。支払の行は数えない）
```

- 契約金額が未入力のとき、原価が 0 円のとき、仕入先台帳を読めないときは、粗利を出さず理由を表示する。
- 材料費が入っていない（工事コードが無い・台帳に行が無い）、日報の無い作業項目がある、などは注意書きで知らせる。
- 契約金額は工事基本設定で入れる。「受注した見積から入れる」は、現場に紐付いた受注の見積の税込合計から税抜合計を戻して足す（`subtotalFromTotal`）。自動では入れない。
- 契約金額と粗利は管理者・事務だけが見られる（2026-12-22 決定）。`Projects` の基表は RLS で管理者・事務だけが読める。作業員画面は、作業項目を見積金額の無い `project_tasks_directory` から読む。
- 人工単価は `cost_settings`（id=1 の固定 1 行。読むのは管理者・事務、書くのは管理者）に置く。作業員が読める `system_settings` に置くと、目標時間 × 人工単価 で見積金額を逆算できるため。

### 見積書明細の行タイプ

| `item_type` | 役割 |
|-------------|------|
| `category` | 工種大カテゴリ（集計対象外の見出し行） |
| `item` | 通常明細行（数量 × 単価 = 金額） |
| `subtotal` | 工種小計行（直前カテゴリまでのitem合計） |
| `fixed` | 固定費行（諸経費等、自動計算対象外） |
| `comment` | 備考・注釈行（金額欄なし、集計対象外） |

### 見積書PDF生成

`src/EstimatePDF.jsx` で `@react-pdf/renderer` を使用。日本語フォント（NotoSansJP）を `public/fonts/` からフェッチしてPDF内に埋め込む。

---

## 7. 外部連携

### Supabase Storage（印鑑画像）

`system_settings` の `stamp_company_url` / `stamp_representative_url` に保存した画像URLを、見積書PDF内に埋め込んで出力する。

```
アップロード先バケット: stamps
ファイル名命名規則: {type}_{timestamp}.{ext}
  例: company_1716000000000.png
      representative_1716000000001.png
```

### Supabase Auth

- ログインID＋パスワード認証。ID は Auth のメールアドレス `<ID>@login.invalid` として持つ（変換は `src/utils/loginId.js`）。
  移行期間（フェーズ1）は `@` を含む入力を従来のメールアドレスとして受け付ける。設計は [`specs/login-id.md`](specs/login-id.md)
- `AuthProvider` (`src/hooks/useAuth.jsx`) がセッションを保持する
- `office_staff.auth_user_id` で Auth ユーザーと担当者マスタを紐付ける
- `office_staff.worker_id` で担当者を社員（`Workers`）に紐付ける（管理者だけが変更できる）。ログインしている人の社員 ID は `current_employee_id()`（担当者なら `worker_id`、作業員の個人アカウントなら `current_worker_id()`）。組織表・有給の本人判定に使う（`docs/specs/employee-master.md`）
- ID発行・ID割り当て（移行用）・パスワードリセット・ID変更・ログインのある担当者の削除は `manage-staff-login` Edge Function。
  admin は office / worker / viewer の行まで、admin / system_admin の行は system_admin だけが操作できる（DB の `assert_can_manage_staff_login` で判定）
- 管理者の任命・解任（role の admin への変更・admin からの変更）と管理者の行の紐付け変更・削除は system_admin だけ（保護トリガー）
- 本人のパスワード変更は担当者設定の「自分のパスワード変更」（`updateUser` に `current_password` を付け、Auth の「Require current password when updating」で確認）
- メールでのパスワード再設定（`ResetPasswordScreen`）と `invite-staff` は移行期間のみ残す（フェーズ2で撤去）
- **anon key は秘密情報ではない**。アクセス制御は必ずRLSで実装する

### Supabase Edge Functions

| Function | 役割 |
|----------|------|
| `gemini-optimize` | Gemini API のプロキシ（APIキーをサーバー側で秘匿） |
| `manage-staff-login` | 担当者・作業員（`target: 'worker'`）のログインID発行・割り当て・パスワードリセット・ID変更・削除、作業員の退職日に合わせた BAN（Service Role キー使用。作業員は [`specs/worker-login.md`](specs/worker-login.md)） |
| `invite-staff` | 担当者の招待メール送信（移行期間のみ。画面からは呼ばない。フェーズ2で削除） |
| `lineworks-notify` | LINE WORKS Bot から作業員へのテキストの手動送信（管理者のみ。システム設定 → LINE WORKS） |
| `lineworks-dispatch` | 承認の LINE WORKS 通知の送信。DB（pg_net）から呼ばれ、`notification_outbox` に積まれた行を送る（`verify_jwt = false`。代わりに DB が付けるヘッダ `x-dispatch-token` を `lineworks_dispatch_token` と比べる） |

### LINE WORKS（承認の通知）

- 残業・作業手当の承認待ち／承認済み、見積の承認依頼／承認・差し戻しを、LINE WORKS Bot から本人へ個人宛てに送る。設計は [`specs/lineworks-approval-notifications.md`](specs/lineworks-approval-notifications.md)
- DB のトリガーが `notification_outbox` に積み、pg_net で `lineworks-dispatch` を呼ぶ。送れなければ pg_cron が 5 分おきに 3 回まで送り直す
- 宛先は `Workers.lineworks_user_id`（作業員）と `office_staff.lineworks_user_id`（担当者。空なら同じログインの作業員の ID）
- 認証情報は Edge Functions の Secrets（`LINEWORKS_*`）。共通処理は `supabase/functions/_shared/lineworks.ts`
- 種類ごとの ON/OFF と通知に入れる URL は `system_settings`（システム設定 → LINE WORKS）

### Google Generative AI (Gemini)

`src/utils/aiOptimizeUtils.js` にて Excelインポート時の項目名正規化に使用。

- **用途**: Excelから読み取った工種名・項目名を、システムのマスタデータに近い表記へ自動変換
- **呼び出し経路**: `supabase.functions.invoke('gemini-optimize', ...)`
- **APIキー**: Supabase Edge Functions の Secrets `GEMINI_API_KEY`
  （旧 `VITE_GEMINI_API_KEY` は廃止。フロントエンドの環境変数には置かない）
- **利用量管理**: `getDailyApiUsage()` で当日のリクエスト数・トークン数をlocalStorageで管理（Edge Functions のレスポンスに含まれるメタデータを集計）

### Vercel デプロイ

- `main` ブランチ → 本番環境（Production）に自動デプロイ
- PRブランチ → プレビュー環境（Preview URL）を自動生成
- ビルドコマンド: `npm run build`
- 出力ディレクトリ: `dist/`
- 配信ヘッダは `vercel.json`（X-Frame-Options・HSTS・nosniff・Referrer-Policy・Permissions-Policy・CSP）。CSP は Report-Only で様子を見たあと、
  ログイン後の各画面と PDF を確かめて実際に効かせた（2026-12-22）。外部の URL を新しく読む・iframe に出すときは CSP にも足す。
  Supabase は本番のプロジェクトのホスト名だけを許可している（`*.supabase.co` にすると他人のプロジェクトへの送信も通るため）。プロジェクトを移すときは `vercel.json` も直す。
  `npm run preview` は同じヘッダを付けるので、手元で違反を確かめられる（Service Worker が残した HTML は古いヘッダのままなので、先に消す）。
  Service Worker が HTML をヘッダごと保存するため、`vercel.json` だけを変えた版は、次に HTML の中身が変わるまで既存の端末に届かない。
  天気予報の取得では、読み込んだページの HTML にある `onerror` などで違反が 1 種類記録されるが、`DOMParser` で読むだけなので表示に影響しない。
  `window.open('')` で開いた窓も CSP を引き継ぐので、書き込む HTML に `onclick` などを書かず、`public/` に置いた JS を読み込む（日報の印刷画面は `public/print-window.js`。
  開いた側から処理を付けると、元のタブを閉じたときに動かなくなる）
- バンドルの分け方（ロードマップ P1-1）: 4つの画面は `App.jsx` で `lazyWithReload`（`utils/chunkLoad.js`）により別チャンク。
  PDF（`@react-pdf/renderer`）・Excel（`xlsx-js-style`）・見積エディタ・管理画面の一部のタブは使うときに動的 import する。
  チャンクの読み込みに失敗したら1回だけ再読み込みする。上限は `scripts/check-bundle-size.mjs`

---

## 8. 設計方針とコーディング規約

### ディレクトリ責務の分離

| ディレクトリ | 格納すべきもの |
|-------------|---------------|
| `src/components/` | UIコンポーネント（Supabase呼び出し禁止） |
| `src/hooks/` | Supabase通信・状態管理ロジック |
| `src/utils/` | ビジネスロジック・変換処理（原則は副作用なし。ただし例外として `stampStorage.js`（印鑑画像の Storage）・`aiOptimizeUtils.js`（Edge Function 呼び出し）は Supabase を呼び、`offlineCache.js`・`taskOrderUtils.ts`・`weatherUtils.js` などは localStorage を読み書きする） |
| `src/lib/` | 外部ライブラリの初期化（`supabase.js`）と、承認申請・承認のお知らせのDB操作（`overtimeApprovals.js` / `workAllowanceApprovals.js` / `approvalNotices.js`） |
| `src/features/` | 機能別のモジュール（`paint/`・`lineworks/`・`scheduleShare/`。Supabase 呼び出しを含む） |

### Supabase操作のルール

- UIコンポーネントから直接 `supabase.from()` を呼び出さない
- 必ず `src/hooks/` のモジュール（`useDailyReport.js` のようにフックではなく関数をまとめたものもある）、`src/lib/` の承認申請モジュール（`overtimeApprovals.js` / `workAllowanceApprovals.js` / `approvalNotices.js`）とエラーの記録（`errorLog.js`）、`src/features/` の機能別モジュール（`paint/supabasePaint.js` / `lineworks/lineworksNotify.js` / `scheduleShare/scheduleShareApi.js`）、または `supabaseEstimates.js` のようなサービス関数を経由する
- エラーは `showToast('...', 'error')` でユーザーに通知する。理由は `errorReason(error)`（`utils/errorMessage.js`）で日本語にし、`error.message` をそのまま出さない
- 受け止めたエラーは `console.error('何をしていたか', error)` に出す。本番ではこれが `client_errors` に残る（`lib/errorLog.js`）

### 削除確認のルール

- `window.confirm()` / `window.prompt()` は使用禁止
- `useConfirm()` フックの `confirm()` / `prompt()` を使用する（推奨）

`ConfirmProvider` がアプリ全体をラップしているため、モーダルのstateを各コンポーネントで持つ必要はない。
`await` で結果を受け取れるので、削除処理を素直に直列で書ける。

```jsx
import { useConfirm } from './components/ConfirmProvider';

const { confirm, prompt } = useConfirm();

const handleDelete = async (item) => {
    const ok = await confirm({
        title: '削除の確認',
        message: 'この操作は元に戻せません。削除しますか？',
    });
    if (!ok) return;
    await deleteItem(item.id);
};
```

`<ConfirmModal>` を直接使う場合（既存コードの保守時）は、必ずコンポーネントのルート要素の**内側**に
配置する（JSX兄弟要素エラー防止）。

### マジック文字列の禁止

プロジェクトステータスや行タイプ等の固定値は `src/utils/constants.js` の定数を使用する。

```javascript
// NG
if (project.status === '施工中') { ... }

// OK
import { PROJECT_STATUS } from './utils/constants';
if (project.status === PROJECT_STATUS.IN_PROGRESS) { ... }
```

### 数値入力フィールド

金額・工数など、負値が存在しない数値には必ず `min="0"` を付与する。

```jsx
<input type="number" min="0" value={amount} onChange={...} />
```

### アクセシビリティ

アイコンのみのボタンには `aria-label` と `title` を必ず付与する。

```jsx
<button aria-label="削除" title="削除">
    <Trash2 size={16} />
</button>
```

### エラーバウンダリ

`src/components/ErrorBoundary.jsx` の `<ErrorBoundary>` コンポーネントでアプリ全体をラップし、未捕捉エラーによる白画面を防ぐ。捕まえたエラーは `client_errors` に残す。

```jsx
// App.jsx
<ErrorBoundary>
    <AuthProvider>
        <AdminApp />
    </AuthProvider>
</ErrorBoundary>
```

### 型定義とTypeScript

段階的にTypeScriptへ移行中。新規のユーティリティ・型定義は `.ts` で追加する。

- `src/types/supabase.ts` — DB の型定義（Supabase CLI で自動生成。`src/types/` にあるのはこのファイルだけ）
- `src/utils/dateUtils.ts`, `src/utils/workTimeUtils.ts` — 移行済み
- 既存の `.jsx` を一括変換する必要はない（触るファイル単位で移行）

### テスト

| コマンド | 内容 |
|---------|------|
| `npm test` | Vitest によるユニットテスト（`src/**/*.test.{js,jsx,ts}`。大半は `.test.js`） |
| `npm run test:e2e` | Playwright による E2E テスト。手元の PC の Supabase にログインして、日報の送信・承認などを通しで確かめる（[`e2e.md`](e2e.md)） |

ビジネスロジック（工数計算・日付処理・原価集計）は `src/utils/` に置いてテスト可能な形を保つ。

---

## 9. クリティカルパス

改修時に影響範囲が広く、追従漏れが起きやすい箇所。

### 1. 日報スキーマ（`TaskRecords`）の変更

- **影響範囲**: `useSupabaseData.js`（取得・成形）、`WorkerApp.jsx`（入力UI）、
  `DailyReportTab.jsx`（承認）、`DashboardTab.jsx` / `useDashboardStats.js`（原価集計）、
  `workTimeUtils.ts`（労働・残業時間の計算）
- **注意点**: カラム追加・削除時は計算ロジックまで追従させること。集計ズレは画面上で気づきにくい。

### 2. プロジェクトスキーマ（`Projects`）の変更

- **影響範囲**: `useProjects.js`、`AssignmentChartTab.jsx`（工程表描画）、`MasterTab.jsx`、
  `ScheduleViewApp.jsx`

### 3. 見積スキーマ（`estimates`, `estimate_items`）の変更

- **影響範囲**: `supabaseEstimates.js`（DB操作）、`estimate-editor/EstimateEditor.jsx` と `components/estimate/*`（入力UI）、
  `EstimatePDF.jsx`（PDF出力）、`excelImportUtils.js`（Excel取込）
- **注意点**: 明細の保存は `save_estimate_items_v2` RPC で原子的に行う（
  `supabase/migrations/20260707060352_create_save_estimate_items_rpc.sql`、v2 は `20260716024742_save_estimate_items_v2.sql`）。
  DELETE→INSERT を個別に発行する実装に戻すと、途中失敗で明細が全消失する。

### 4. RLSポリシーの変更

- **影響範囲**: 全アプリ。anon key はクライアントに露出するため、**アクセス制御はRLSのみが実質的な防御**。
- **注意点**: ロール追加時は `workers_directory` など参照系ビューのポリシー追加漏れに注意
  （実例: `20260721031313_allow_worker_role_workers_directory.sql`）。
  詳細は [`specs/security-permissions.md`](specs/security-permissions.md)。
