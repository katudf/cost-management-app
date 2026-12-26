# docs/ — ドキュメント一覧

工事原価管理システムのドキュメントです。**現行仕様を知りたい場合は `design.md` と `specs/` を見てください。**

## 構成

| パス | 内容 | 更新すべきか |
|------|------|-------------|
| [`design.md`](design.md) | システム設計書。全体構成・DB設計・データフロー・コーディング規約・クリティカルパス | ✅ コード変更に追従させる |
| [`specs/`](specs/) | 機能単位の詳細仕様 | ✅ 該当機能の変更時に更新 |
| [`roadmap.md`](roadmap.md) | UX/UI改善・機能追加のロードマップ（2026-12-08 作成） | ✅ フェーズ完了時に更新 |
| [`e2e.md`](e2e.md) | 自動の画面テスト（E2E）の動かし方・足し方 | ✅ テストの仕組みを変えたときに更新 |
| [`manuals/`](manuals/) | エンドユーザー向け操作マニュアル | ✅ UI変更時に更新 |
| [`archive/`](archive/) | 過去の実装作業ログ | ❌ 参照のみ。現行仕様の根拠にしない |
| `test_data/` | 動作確認用データ（`scripts/upload_purchase_ledger.js` が参照） | — |

## specs/

| ファイル | 内容 |
|---------|------|
| [`security-permissions.md`](specs/security-permissions.md) | 認証・ロール・RLSポリシー設計（最も新しい仕様書） |
| [`estimate-workflow.md`](specs/estimate-workflow.md) | 見積書の承認ワークフローと既知課題 |
| [`login-id.md`](specs/login-id.md) | 独自ログインIDへの切り替え設計（フェーズ1公開済み） |
| [`worker-login.md`](specs/worker-login.md) | 作業員の個人ログイン（共有アカウント＋名前選択の廃止）設計（フェーズA本番反映済み・フェーズBの3・4が残り） |
| [`subcontractors.md`](specs/subcontractors.md) | 下請け会社の正式管理（会社マスタ・常用/請負契約・原価・配置表）設計（A・B・C本番適用済み。既存記録の紐づけも 2026-12-10 に完了） |
| [`worker-daily-report-refactor.md`](specs/worker-daily-report-refactor.md) | 作業員日報画面（WorkerApp.jsx）のリファクタリング設計と、先に直す不具合・UI改善候補・DB側の課題（フェーズ0.5の不具合修正済み・分割は未着手） |
| [`early-overtime-travel.md`](specs/early-overtime-travel.md) | 早出の扱い（遠方現場の出発時間・現場環境の作業開始可能時刻・条件外の早出の承認・新しい日報様式）設計（本番反映済み・2026-12-01 から適用） |
| [`site-manager-overtime-approval.md`](specs/site-manager-overtime-approval.md) | 現場管理者による残業承認の分離（工事基本設定に現場管理者4枠、管理側と作業員側で承認者を分ける）設計（実装済み・DB は本番適用済み・画面は本番公開済み） |
| [`lineworks-approval-notifications.md`](specs/lineworks-approval-notifications.md) | 承認の LINE WORKS 通知（残業・作業手当・見積の承認をアプリの外で知らせる）設計（本番反映済み・2026-12-07） |
| [`daily-report-db-hardening.md`](specs/daily-report-db-hardening.md) | 日報まわりの DB 権限・整合性の改善（M1〜M4・F2 本番反映済み） |
| [`employee-master.md`](specs/employee-master.md) | 社員マスタの整理（`Workers` を社員マスタにし、`office_staff` を `worker_id` でつなぐ。雇用区分）設計（2026-12-14 実装。DB は本番適用済み・画面は main。担当者の登録の統合は未着手） |
| [`organization-chart.md`](specs/organization-chart.md) | 組織表（部署の階層・所属・部署長、承認者のたどり方）設計（2026-12-14 実装。DB は本番適用済み・画面は main。前提: employee-master） |
| [`paid-leave.md`](specs/paid-leave.md) | 有給管理（付与・残日数・申請・2 段階承認・年 5 日の取得義務・管理簿）設計（2026-12-14。第 1〜4 段階をすべて main にマージ済み（DB の変更は第 1〜3 段階で本番適用済み。第 4 段階の管理簿は DB の変更なし）。前提: organization-chart） |
| [`supplier-ledger.md`](specs/supplier-ledger.md) | 仕入先台帳（元のシステムの仕入・支払を写したもの。工事CDで現場に紐付く）設計（本番適用済み・全件移行済み） |
| [`paint-from-ledger.md`](specs/paint-from-ledger.md) | 仕入先台帳からの塗料の抽出・塗料データベースへの登録・仕入単価の表示 設計（2026-12-23。本番の DB に適用済み） |
| [`client-errors.md`](specs/client-errors.md) | 画面で起きたエラーの記録と、エラーの日本語の理由（2026-12-26。本番の DB に適用済み） |
| [`paint-usage-rates.md`](specs/paint-usage-rates.md) | 塗料の標準使用量を範囲と条件つきで登録・表示する 設計（2026-12-24。本番の DB に適用済み） |
| [`estimate-material-cost.md`](specs/estimate-material-cost.md) | 見積の明細に塗装仕様を結び付け、材料原価と「かけられる人工」を社内だけに出す 設計（2026-12-26。実装済み・本番には未適用） |
| [`login-monitoring.md`](specs/login-monitoring.md) | 不正アクセスの検知（成功したログインの記録・初めての端末／国外 IP の通知・休眠アカウントの一覧・全端末からログアウト）設計（2026-12-21。設計のみ・未実装） |
| [`RELEASES.md`](specs/RELEASES.md) | **本番反映の台帳**（各機能の本番適用状況の正本） |
| [`database.md`](specs/database.md) | テーブル定義（DDL）。最終的な正は `supabase/migrations/` |

## manuals/

| ファイル | 対象 |
|---------|------|
| [`admin-manual.md`](manuals/admin-manual.md) | 管理者画面（AdminApp）の全機能 |
| [`worker-manual.md`](manuals/worker-manual.md) | 作業員画面（WorkerApp）の日報入力 |
| [`role-overview.md`](manuals/role-overview.md) | 役割別の使い分け概要 |
| [`estimate-editor-manual.md`](manuals/estimate-editor-manual.md) | 見積エディタでの見積書作成 |
| [`assignment-chart-manual.md`](manuals/assignment-chart-manual.md) | 配置表の編集操作（スクリーンショット付き。PDF版: [`assignment-chart-manual.pdf`](manuals/assignment-chart-manual.pdf)） |

## archive/

機能追加ごとの作業ログ（`task.md` / `implementation_plan.md` / `walkthrough.md` の3点セット）を
機能名ディレクトリ単位で保存しています。実装当時の検討経緯を追うためのもので、
**現在のコードと一致しない記述を多く含みます**。

現行の仕様は必ず `design.md` / `specs/` またはコード自体を参照してください。

## ドキュメント更新のルール

- アプリの画面が増えた／認証の仕組みが変わった → `design.md` §1〜§2
- テーブル・カラム・ステータス値が変わった → `design.md` §3 と `specs/database.md`
- 規約（禁止事項・推奨パターン）が変わった → `design.md` §8 と ルートの `CLAUDE.md`
- 新機能の設計を書き起こす → `specs/` に新規ファイルを作る（`archive/` には置かない）
