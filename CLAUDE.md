# CLAUDE.md — 工事原価管理システム

## プロジェクト概要

建設業向けの工事原価管理Webアプリ。Supabase (PostgreSQL) をバックエンドに、React + Vite で構築したSPA。
- **管理者画面** (`AdminApp.jsx`): 原価・見積・作業員・工程管理（認証必須）
- **作業員画面** (`WorkerApp.jsx`): 日報入力（スマホ対応、認証必須）
- **工程表閲覧** (`ScheduleViewApp.jsx`): 読み取り専用（ログイン、または共有キー付きURLで閲覧）
- **在庫管理** (`InventoryApp.jsx`): 資材の在庫数の管理（入出庫の履歴は持たず、数量を直接更新する。認証必須）
- URL クエリパラメータ `?mode=worker|schedule|inventory` で画面切替（`App.jsx`）
- PWA用に `worker.html` / `inventory.html` / `schedule.html` の専用エントリーポイントあり（パスでもモード判定。`?mode=schedule` は `schedule.html` へ転送される）

詳細: [`docs/design.md`](docs/design.md)（設計・アーキテクチャ全般） / [`docs/README.md`](docs/README.md)（ドキュメント一覧）

## 開発コマンド

```bash
npm run dev       # 開発サーバー（localhost:5173）
npm run build     # 本番ビルド
npm run preview   # ビルドプレビュー
npm test          # ユニットテスト（Vitest）
npm run e2e:start # E2E用のローカルSupabaseを起動（Docker が要る。docs/e2e.md）
npm run test:e2e  # E2Eテスト（Playwright）
```

## 環境変数

`.env` ファイルに設定（`.env.example` 参照）:
- `VITE_SUPABASE_URL` — Supabase Project URL（必須）
- `VITE_SUPABASE_ANON_KEY` — Supabase anon key（必須）
- ※ Gemini API キーはフロントエンド環境変数から廃止され、Supabase Edge Functions の Secrets (`GEMINI_API_KEY`) として管理されるようになりました。

## 技術スタック

React 18 / Vite 5 / TailwindCSS 3 / Supabase / @react-pdf/renderer / xlsx-js-style / lucide-react

## 主なファイル構成

```
src/
├── App.jsx                    # ルート（画面切替 / ErrorBoundary / AuthProvider）
├── AdminApp.jsx               # 管理者アプリ本体
├── WorkerApp.jsx              # 作業員アプリ本体
├── ScheduleViewApp.jsx        # 工程表閲覧
├── InventoryApp.jsx           # 在庫管理
├── components/
│   ├── tabs/                  # AdminApp の各タブ（+ tabs/settings/）
│   ├── auth/                  # LoginScreen, ResetPasswordScreen
│   ├── estimate/              # 見積のモーダル（承認・提出・失注理由・顧客の照合・明細の取込）
│   ├── dashboard/             # ダッシュボードの表示切替
│   ├── assignment/            # 配置表の行・ポップアップ
│   └── ConfirmProvider.jsx    # useConfirm()（confirm/prompt）
├── hooks/
│   ├── useSupabaseData.js     # マスタデータ一括取得（中心的なフック）
│   ├── useAuth.jsx            # 認証セッション・ロール判定
│   ├── useProjects.js         # プロジェクトCRUD
│   ├── useWorkers.js          # 作業員CRUD
│   └── useInventory.js        # 在庫・倉庫
├── utils/
│   ├── constants.js           # 定数（PROJECT_STATUS, ESTIMATE_STATUS, ITEM_TYPE等）
│   ├── workTimeUtils.ts       # 人工・労働時間計算
│   └── projectUtils.js        # 原価集計
├── types/supabase.ts          # DBの型定義（自動生成。TypeScript段階移行中）
├── estimate-editor/EstimateEditor.jsx  # 見積書WYSIWYGエディタ（大きなファイル）
├── supabaseEstimates.js       # 見積DB操作（ソフト削除・復元含む）
└── lib/supabase.js            # Supabaseクライアント
```

## 設計上の重要なルール

### ドキュメントとコードの食い違い
- ドキュメントと既存のコードが食い違うときはコードの書き方に従い、見つけた食い違いを最後の返答ですべて挙げること

### Supabase呼び出し
- UIコンポーネントから直接 `supabase.from()` を呼ばない
- 必ず `src/hooks/` のモジュール（`useDailyReport.js` のようにフックではなく関数をまとめたものもある）、`src/lib/` の承認申請モジュール（`overtimeApprovals.js` / `workAllowanceApprovals.js` / `approvalNotices.js`）、`src/features/` の機能別モジュール（`paint/supabasePaint.js` / `lineworks/lineworksNotify.js` / `scheduleShare/scheduleShareApi.js`）、または `supabaseEstimates.js` を経由する

### 削除確認
- `window.confirm()` / `window.prompt()` は使用禁止
- `useConfirm()` フック（`src/components/ConfirmProvider.jsx`）の `confirm()` / `prompt()` を使う
  - `const ok = await confirm({ title, message }); if (!ok) return;`
- `ConfirmModal` を直接使う場合は必ずルート要素の**内側**に配置（JSX兄弟要素エラー防止）

### マジック文字列
- プロジェクトステータス等は `src/utils/constants.js` の定数を使用
- `PROJECT_STATUS.IN_PROGRESS` など（`'施工中'` と直書きしない）

### 数値入力
- 金額・工数など負値不要の `<input type="number">` には `min="0"` を付与

### アイコンボタン
- アイコンのみのボタンには `aria-label` と `title` を付与

### エラー通知
- エラーは `showToast('メッセージ', 'error')` でユーザーに通知する（`useToast()` フック）

## 主要DBテーブル（Supabase）

| テーブル | 役割 |
|----------|------|
| `Projects` | 工事案件（status: 見積/予定/施工中/完了） |
| `ProjectTasks` | 工種マスタ |
| `TaskRecords` | 日報（作業員×工種×日付） |
| `SubcontractorRecords` | 協力業者記録 |
| `Assignments` | 配置表データ |
| `Workers` | 作業員マスタ |
| `WorkerCertifications` | 資格情報 |
| `estimates` / `estimate_items` | 見積書ヘッダー・明細 |
| `Customers` | 顧客情報 |
| `office_staff` | 担当者（事務・営業） |
| `system_settings` | システム設定（id=1 固定行。作業員も読めるので金額を置かない） |
| `cost_settings` | 人工単価（id=1 固定行。管理者・事務だけが読める） |
| `SupplierLedgerEntries` | 仕入先台帳（仕入・支払。工事CDで現場に紐付く） |
| `paint_products` / `paint_product_packages` / `paint_item_aliases` | 塗料製品・容量・台帳の品名の辞書（品名で仕入先台帳と結び付く） |
| `paint_product_usage_rates` | 塗料製品の標準使用量（回数・塗り方・下地の条件ごとに1行。先頭が代表） |
| `PurchaseRecords` | 旧仕入帳（画面なし。データだけ残す） |
| `InventoryItems` / `Warehouses` | 資材在庫・保管場所 |
| `workers_directory` | 作業員名簿ビュー（在庫アプリ等の参照用） |

## 注意点

- `public/fonts/` にNotoSansJPを格納。PDF生成時にフェッチして埋め込むため、devサーバー起動中でないとPDFプレビューが崩れる場合あり
- Gemini APIキーのセキュリティ: クライアント側の漏洩を防ぐため、Supabase Edge Functions 経由の呼び出しに移行しました。キーは本番 Supabase の Secrets で設定します。
- `system_settings` テーブルは `id=1` の固定1行で管理。INSERT不要、UPDATEのみ

## コンテキスト節約ルール

- `src/types/supabase.ts`（自動生成・約2000行）は丸読みしない。テーブル名・型名で Grep し、該当箇所だけ offset/limit で読む
- 1000行超のファイル（`WorkerApp.jsx`, `estimate-editor/EstimateEditor.jsx`, `useAssignmentState.js` 等）も、まず Grep で位置を特定してから範囲指定で読む
- 設計資料の正本は `docs/design.md`。`docs/*.docx` と `docs/archive/` は読まない（ユーザーから指示があった場合を除く）
- 一時ファイル（スクショ等）はプロジェクト直下ではなくスクラッチパッドに置き、`tmp-*` は使用後に削除する

## 複数エージェントでの作業

分担は `docs/AGENTS.md` を参照。
**実装の書き込みはデスクトップ版 Claude Code に寄せる。** Herdr の検証役は
`docs/handoff/` 内の自分のファイルだけを書く。
