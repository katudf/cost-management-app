# 有給管理（付与・残日数・申請・2 段階承認・管理簿） 設計書

- 作成日: 2026-12-14
- 状態: §1.1・§1.2 の論点は 2026-12-14 にユーザーと決定済み。第 1 段階（付与と残日数）・第 2 段階（申請と承認）を実装（2026-12-14、ブランチ `feat/paid-leave`。§10）。本番適用済み・main にマージ済み（2026-12-14）
- 前提: `docs/specs/employee-master.md`（社員マスタ・雇用区分）と `docs/specs/organization-chart.md`（部署・部署長・承認者のたどり方）が先に入っていること
- きっかけ: 有給の「取った記録」は日報から配置表に入るが、付与・残日数・時効・年 5 日の取得義務・申請と承認を扱う仕組みがない
- 根拠: リポジトリのマイグレーション（2026-12-14 時点の最新 `20261210090000_cert_expiry_lineworks_digest.sql`）と画面のコード
- 関連: `src/utils/leaveUtils.js` / `src/hooks/useWorkerLeave.js` / `supabase/migrations/20261116000000_worker_day_leave.sql`（日報からの有給・振休の入力）、
  `docs/specs/lineworks-approval-notifications.md`（通知の仕組み）

---

## 1. 目的と決めたこと

- 社員ごとに付与（付与日・日数・有効期限）を記録し、残日数・時効・年 5 日の取得義務を管理者が見られるようにする
- 有給は申請して部署の上長が 2 段階で承認する。日報から直接入れる今の入力も残し、事後の承認にかける
- 法律で求められる年次有給休暇管理簿（労基則 24 条の 7）を画面と Excel で出す

振休は残日数を持たない別の仕組みなので、今のまま変えない。

### 1.1 ユーザーと決めたこと（2026-12-14）

| # | 論点 | 決定 |
|---|---|---|
| L1 | 作る範囲 | 付与・残日数の管理と、申請・承認の両方 |
| L2 | 日報からの直接入力 | 残す。事前に分かる休みは申請、急な休みは日報から入れて事後に承認を受ける |
| L3 | 日報から入れた有給の扱い | 配置表（`Assignments`）にすぐ入れ、同時に承認待ちの申請を自動で作る。却下されたら配置表の行を消して本人に知らせる |
| L4 | 承認者 | 組織表の上長が 2 段階で承認する（`organization-chart.md` §3）。承認の流れは申請したときに確定して保存する。承認者が見つからなければ事務・管理者が代わりに承認する |
| L5 | 付与の基準日 | 付与は「付与日・日数・有効期限」の記録として持ち、入社日基準・全員同じ基準日のどちらにも対応できる作りにする。最初は入社日基準（法律どおり）で自動の案を出し、管理者が確認して確定する |
| L6 | 使い始めるときの残日数 | 人ごとに、有効期限ごとの残日数を 1 回だけ入れる。その年度の取得済みの日数（年 5 日の判定用）は、配置表から数えた案を管理者が確認する |
| L7 | 取得の単位 | 終日と半日（午前・午後）だけ。時間単位は扱わない |
| L8 | 承認後の取りやめ | 取得日より前なら本人が取り消せる（承認者には通知だけ）。取得日以後は事務・管理者だけが取り消せる。承認待ちはいつでも本人が取り下げられる |
| L9 | LINE WORKS の通知 | 承認待ち（段ごとに、その段の承認者へ）・承認／却下（本人へ）・承認後の取り消し（承認した人たちへ）。承認者なしの申請は事務・管理者へ |
| L10 | 年 5 日の取得義務 | 管理者画面の一覧と、ホームの通知（期限まで一定の月数を切って 5 日に届かない人）。月数は設定で変えられる（既定 3 か月）。作業員画面には出さない |
| L11 | 管理簿 | 画面で見られ、Excel（全員分を 1 ファイル・1 人 1 シート）にも出せる。付与・申請の記録は消さない（取り消し・却下も状態として残す） |
| L12 | 残日数が足りないとき | 事前の申請は止める。日報から入れた有給は止めずに、承認者へ「残日数が足りません」と警告する。残日数は「確定した残り − 承認待ち」で判定する |
| L13 | 管理者画面だけを使う人の申請 | 管理者画面にも「自分の有給」の画面を作る。申請・承認の部品は作業員画面と共通 |
| L14 | 付与・修正の権限 | admin と office の両方。手で直すときは理由を必須にして履歴を残す |
| L15 | 消化の順番 | 古い付与分から先に引く |
| L16 | 承認待ちのまま取得日を迎えたとき | 承認待ちのまま残し、取得日の前日に承認者と事務・管理者へ催促を送る。取得日を過ぎても承認・却下できる |
| L17 | 承認待ちの事前申請の表示 | 配置表・工程表に「有給（申請中）」と薄く重ねて表示する。`Assignments` には書かない（帳票・集計に入らない） |
| L18 | 出勤率 8 割 | システムでは判定しない。付与の案を確定するときに管理者が外す（理由を残す） |
| L19 | 雇用区分 | 正社員・パート・役員を持ち、パートは比例付与、役員は既定で対象外（`employee-master.md` E4） |

### 1.2 ユーザーと決めたこと（2026-12-14、設計書を書いたあとに追加で決定）

| # | 論点 | 決定 |
|---|---|---|
| P1 | 退職したとき | 退職日で残日数は失効させる（記録は残す）。退職日より後の日は申請できない。管理簿には「退職で消えた日数」として出す。買い取りは扱わない（必要なら手での修正に理由「買い取り」で記録する） |
| P2 | 休職・育休中の付与 | 付与の案は通常どおり出し、確定するかは管理者が判断する。社員マスタの「休職中」（オン・オフだけ。`employee-master.md` §3.1）が立っている人は、案の横に「休職中」と出す。育児・介護・産前産後・労災の休業は出勤とみなすので、通常は付与する |
| P3 | 事務・管理者が配置表で直接「有給」を入れたとき | 本人の代わりに出した申請として承認待ちにする（日報から入れたときと同じ扱い。`source = 'admin'`、入れた人を `requested_by` に残す）。配置表にはすぐ入る |
| P4 | 公開用の工程表（共有キーの URL、`get_public_schedule`） | 「有給（申請中）」は出さない。承認済みの有給の出し方は今のまま変えない |

---

## 2. 今の仕組み（2026-12-14 時点）

- 有給・振休は `Assignments` の「現場なし」行（`projectId IS NULL`）で、`title` が `有給` / `有給(午前)` / `有給(午後)`（と振休の 3 種）。重みは終日 1・半日 0.5（`_leave_weight()`）
- 作業員は `Assignments` に書けないため、日報画面からは RPC `save_worker_day_leave(p_worker_id, p_worker_name, p_date, p_entries)` でその日の休みを置き換える
- 管理者は配置表（`AssignmentChartTab.jsx` / `useAssignmentState.js`）で直接 `Assignments` を書く
- 旧来の「【会社】有給」などの共通現場に付けた過去の記録もある（`design.md`。今は現場一覧に出さない）
- 通知は `notification_outbox` に積み、Edge Function `lineworks-dispatch` が送る。種類は `kind` の CHECK で決まる（最新は `20261210090000`）。`pg_cron` は導入済み

---

## 3. DB の変更

マイグレーションは段階（§6）ごとに分ける。

### 3.1 `paid_leave_grants`（付与）

| 列 | 型 | 内容 |
|---|---|---|
| `id` | bigint identity PK | |
| `worker_id` | bigint NOT NULL → `Workers(id)` ON DELETE RESTRICT | 社員（記録を消さないため RESTRICT） |
| `grant_date` | date NOT NULL | 付与日（年 5 日の期間の起点） |
| `expires_on` | date NOT NULL | 有効期限（既定は付与日の 2 年後の前日） |
| `days` | numeric(4,1) NOT NULL CHECK (days >= 0) | 付与日数 |
| `source` | text NOT NULL | `'auto'`（自動の案から確定）／`'manual'`（手で追加）／`'migration'`（使い始めの残日数） |
| `status` | text NOT NULL | `'confirmed'`／`'excluded'`（案を外した。L18） |
| `basis` | jsonb | 付与の根拠（雇用区分・週の所定日数／時間・勤続月数）。後から社員マスタを直しても残る |
| `pre_system_taken_days` | numeric(4,1) NOT NULL DEFAULT 0 | 使い始める前にこの付与の期間で取った日数（年 5 日の判定用。`source = 'migration'` だけ。L6） |
| `note` | text | 理由（外したとき・手で追加したときは必須） |
| `created_by` / `created_at` | | |

- `UNIQUE (worker_id, grant_date)`
- 移行の付与（`migration`）の `days` は「移行時点の残日数」を入れる（過去に使った分は持たない）

### 3.2 `paid_leave_requests`（申請）

| 列 | 型 | 内容 |
|---|---|---|
| `id` | bigint identity PK | |
| `worker_id` | bigint NOT NULL → `Workers(id)` | 申請者 |
| `leave_date` | date NOT NULL | 取得日 |
| `part` | text NOT NULL | `'full'`／`'am'`／`'pm'`（`LEAVE_PART` と同じ） |
| `days` | numeric(2,1) NOT NULL | 1 または 0.5 |
| `source` | text NOT NULL | `'advance'`（事前の申請）／`'daily_report'`（日報から）／`'admin'`（事務・管理者が配置表から本人の代わりに。P3） |
| `status` | text NOT NULL | `'pending'`／`'approved'`／`'rejected'`／`'withdrawn'`（承認前に本人が取り下げ）／`'cancelled'`（承認後に取り消し） |
| `current_step` | integer | 承認待ちの段（1 から）。承認済み・終了は NULL |
| `assignment_id` | bigint NULL → `Assignments(id)` ON DELETE SET NULL | 配置表の行。事前の申請は承認されたときに入る |
| `insufficient_balance` | boolean NOT NULL DEFAULT false | 申請したときに残日数が足りなかった（L12。日報からの申請だけ true になりうる） |
| `reason` | text | 申請の理由（任意） |
| `requested_by` / `created_at` / `decided_at` | | |

- 同じ人・同じ日・同じ時間帯で、終了していない申請（`pending` / `approved`）は 1 件まで（部分 UNIQUE 索引）。終日と半日の組み合わせの規則は `validateLeaveEntries` と同じ
- 退職日より後の `leave_date` は作れない（P1）

### 3.3 `paid_leave_request_steps`（承認の流れ）

| 列 | 型 | 内容 |
|---|---|---|
| `request_id` | bigint → `paid_leave_requests(id)` ON DELETE CASCADE | |
| `step` | integer | 1, 2 |
| `approver_worker_id` | bigint NULL → `Workers(id)` | `resolve_approval_chain()` の結果。承認者なしの申請は step 1 に NULL を 1 行 |
| `decision` | text NULL | `'approved'`／`'rejected'` |
| `decided_by_worker_id` | bigint NULL | 実際に決めた人（事務・管理者の代理を含む） |
| `decided_at` / `comment` | | |

申請したときに `resolve_approval_chain()`（`organization-chart.md` §2.4）を呼び、最大 2 段を保存する（L4）。途中で異動があっても変わらない。

### 3.4 `paid_leave_usages`（どの付与分から引いたか）

`request_id, grant_id, days`。申請が `approved` になったときに、古い付与分から順に割り当てる（L15）。
`cancelled` / `rejected` になったら消す（申請の記録は残る）。期限切れの付与分には割り当てない（取得日 > `expires_on` の付与分は対象外）。

### 3.5 `paid_leave_adjustments`（手での修正）

`grant_id, delta_days, reason NOT NULL, created_by, created_at`。付与日数そのものは書き換えず、増減を記録で足す（L14）。

### 3.6 残日数の計算

付与分ごとに:

```
残り = days + Σ adjustments.delta_days − Σ usages.days      （取得日 ≤ expires_on の分だけ）
```

- 社員の「確定した残り」= 今日時点で期限内の付与分の残りの合計
- 「使える残り」= 確定した残り − 承認待ち（`pending`、`insufficient_balance` を問わず）の日数（L12）
- 期限を過ぎた付与分の残りは「時効で消えた日数」として管理簿に出す
- 退職日以後は 0（P1）。退職日に残っていた分は「退職で消えた日数」として管理簿に出す

計算は DB の関数 `get_paid_leave_balances(p_worker_id bigint DEFAULT NULL, p_on date DEFAULT current_date)` にまとめ、画面と RPC の判定で同じものを使う。

### 3.7 年 5 日の取得義務

`days >= 10` の付与ごとに、期間 `[grant_date, grant_date + 1 年)` の取得日数を数える:

```
取得日数 = pre_system_taken_days + Σ（その期間に leave_date がある approved の申請の days）
```

`get_paid_leave_obligations(p_on date)` が「付与日・期限・取得日数・あと何日」を返す。
付与日数が 10 日に満たない人（パートの比例付与の多く）は対象外。

### 3.8 付与日数の表（`src/utils/paidLeaveUtils.js` と DB の両方に持つ）

勤続 6 か月で初回、以後 1 年ごと。

| 週の所定 | 0.5 年 | 1.5 | 2.5 | 3.5 | 4.5 | 5.5 | 6.5 年以上 |
|---|---|---|---|---|---|---|---|
| 正社員、または週 30 時間以上、または週 5 日以上 | 10 | 11 | 12 | 14 | 16 | 18 | 20 |
| 週 4 日 | 7 | 8 | 9 | 10 | 12 | 13 | 15 |
| 週 3 日 | 5 | 6 | 6 | 8 | 9 | 10 | 11 |
| 週 2 日 | 3 | 4 | 4 | 5 | 6 | 6 | 7 |
| 週 1 日 | 1 | 2 | 2 | 2 | 3 | 3 | 3 |

- 付与の案は、`hireDate` から次の付与日を出し、その時点の雇用区分・週の所定で日数を引く。`paid_leave_eligible = false` の社員と `hireDate` のない社員は案を出さない（後者は一覧で目立たせる）
- 案は画面を開いたときに計算して出し（保存しない）、管理者が確定・外す（理由必須）と `paid_leave_grants` に入る。毎日動く処理は使わない
- 全員同じ基準日（斉一的付与）に移るときは、付与の案の計算だけを差し替える（記録の形は変えない。L5）

### 3.9 申請の RPC（どれも SECURITY DEFINER。本人は `current_employee_id()` で決める）

| RPC | 誰が | 内容 |
|---|---|---|
| `request_paid_leave(p_date, p_part, p_reason)` | 本人 | 事前の申請。使える残りが足りなければエラー（L12）。承認の流れを保存し、step 1 を承認待ちにする |
| `decide_paid_leave(p_request_id, p_decision, p_comment)` | その段の承認者／承認者なしの申請は事務・管理者 | 承認なら次の段へ。最後の段なら `approved` にし、`paid_leave_usages` を割り当て、事前の申請は `Assignments` に有給の行を入れる。却下なら `rejected`。日報からの申請の却下は `Assignments` の行を消す（L3） |
| `withdraw_paid_leave(p_request_id)` | 本人 | `pending` → `withdrawn`。日報からの申請なら `Assignments` の行も消す |
| `cancel_paid_leave(p_request_id, p_reason)` | 本人は取得日より前だけ／事務・管理者はいつでも | `approved` → `cancelled`。`Assignments` の行と usages を消す（L8） |

- 事務・管理者は、承認者がいる申請でも代わりに承認できるか: **できない**（L4。承認者なしのときだけ）。ただし取り消し（`cancel_paid_leave`）はいつでもできる
- 半日の重なり（午前の申請がある日に終日を申請など）は `validateLeaveEntries` と同じ規則で止める

### 3.10 日報・配置表との同期

`Assignments` の有給の行（`title IN ('有給','有給(午前)','有給(午後)')`）の作成・削除を、AFTER INSERT/DELETE トリガーで申請に反映する。

- 申請の RPC（§3.9）が自分で `Assignments` を書くときは、`set_config('app.paid_leave_sync', 'off', true)` を立ててトリガーを素通りさせる
- INSERT（日報の `save_worker_day_leave`、配置表）: 結びつく申請がなければ作る
  - 作業員の個人アカウント・担当者兼作業員が日報から入れた → `source = 'daily_report'`, `status = 'pending'`、使える残りが足りなければ `insufficient_balance = true`（止めない。L12）
  - 事務・管理者が配置表で入れた → `source = 'admin'`, `status = 'pending'`、`requested_by` に入れた人（P3）。残日数の判定は日報からと同じ（止めずに `insufficient_balance`）
- DELETE: 結びつく申請が `pending` なら `withdrawn`、`approved` なら `cancelled`（本人の日報からの削除で取得日以後の場合は止める。L8）
- `save_worker_day_leave` は「その日の休みを置き換える」ので、同じ内容の再保存で申請を作り直さないよう、title が同じ行は消さずに残すように直す
- 振休の行は対象外

### 3.11 通知（`notification_outbox` の `kind` を足す）

| kind | いつ | 宛先 |
|---|---|---|
| `paid_leave_pending` | 申請したとき・前の段が承認したとき | その段の承認者（承認者なしなら事務・管理者） |
| `paid_leave_approved` / `paid_leave_rejected` | 最後の段の承認／どの段でも却下 | 本人 |
| `paid_leave_cancelled` | 承認後に本人が取り消したとき | 承認した人たち |
| `paid_leave_reminder` | 取得日の前日に承認待ちのとき（`pg_cron`、毎日 1 回） | その段の承認者と事務・管理者（L16） |

- 承認者・申請者は `Workers` の人なので、宛先は `recipient_type = 'worker'`。LINE WORKS の ID は `Workers.lineworks_user_id`、空なら `office_staff.worker_id` で結びつく担当者の ID を使う
- 通知の ON/OFF は今の `lineworks_notify_approval_pending` / `lineworks_notify_approval_result` に従う
- 日報からの申請で `insufficient_balance` のときは、本文に「残日数が足りません」を入れる

### 3.12 設定（`system_settings`）

- `paid_leave_obligation_alert_months integer NOT NULL DEFAULT 3`（L10）

### 3.13 RLS

| 表 | SELECT | 書き込み |
|---|---|---|
| `paid_leave_grants` / `adjustments` / `usages` | 事務・管理者は全件。本人は自分の分 | 付与・修正は事務・管理者（RPC 経由）。usages は RPC だけ |
| `paid_leave_requests` / `steps` | 事務・管理者は全件。本人は自分の分。承認者は自分が承認者に入っている申請 | RPC だけ（直接の INSERT/UPDATE/DELETE は許さない） |

承認待ちの表示（L17）用に、`get_pending_paid_leave_overlay(p_start, p_end)` を用意する。返すのは「社員 ID・日・時間帯」だけ（理由は返さない）。配置表と工程表を見られる人に開く。公開用の工程表（`get_public_schedule`）には入れない（P4）。

---

## 4. 画面

### 4.1 管理者画面「従業員」タブの「有給」（新設。`src/components/tabs/PaidLeaveTab.jsx`）

- **一覧**: 社員ごとに、確定した残り・承認待ち・次に失効する日数と日付・年 5 日（取得日数／期限／あと何日）。雇用区分・部署で絞り込み
- **付与の案**: 付与日が来た（または 30 日以内に来る）社員の案。確定・外す（理由必須）・日数を直して確定（理由必須）。「休職中」の社員には案の横に印を出す（P2）
- **申請**: 承認待ち（承認者なしのものを上に）・全件。承認者なしの申請だけ代わりに承認・却下できる。取り消しはいつでも
- **社員の詳細**: 付与分ごとの残り・使った申請・修正の履歴。手での修正（理由必須）
- **移行**: 社員ごとに、有効期限ごとの残日数と、その付与の期間に取った日数（配置表から数えた案を出し、直せる）を入れる（L6）
- **管理簿**: 社員・年度を選んで表示。Excel 出力（`src/utils/paidLeaveLedgerExport.js`、`xlsx-js-style`。1 人 1 シート：基準日・付与日数・取得日の一覧（半日含む）・残日数・時効で消えた日数・退職で消えた日数）

### 4.2 「自分の有給」（共通の部品。`src/components/paidLeave/`）

- 残日数（確定・承認待ち・次に失効する分）
- 申請の入力（日付・終日／午前／午後・理由）。使える残りを超えると押せない
- 自分の申請の一覧（取り下げ・取り消し。取得日以後は取り消せない）
- 承認者の場合は「承認待ち」の一覧（申請者・日付・時間帯・残日数の警告）と承認・却下
- 置き場所: 作業員画面（`WorkerApp.jsx` に「有給」の入口）と、管理者画面（ヘッダーの自分のメニューから開く。L13）

### 4.3 日報画面の休みの入力（`DayLeaveSection.jsx`）

- 有給を選んだとき、使える残りを出す。足りなければ「残日数が足りません。承認者に確認されます」と出す（保存は止めない）
- 保存済みの有給に、申請の状態（承認待ち／承認済み／却下）を出す

### 4.4 配置表・工程表

- 承認待ちの事前申請を「有給（申請中）」として薄く重ねて表示する（L17）。クリックしても編集できない（管理者には申請の詳細を出す）
- 公開用の工程表（共有キーの URL）には出さない（P4）
- 配置表で事務・管理者が有給を入れたときは、「承認待ちになります（承認者：〇〇）」と出す（P3）
- 帳票・Excel・人工の集計（`workerReportModel.js` / `excelExportUtils.js` / `actualsMatrixReport.js`）は `Assignments` だけを見るので変えない

### 4.5 ホームの通知（`HomeLanding.jsx`）

- 年 5 日に届かない人（期限まで `paid_leave_obligation_alert_months` か月を切った人）を、資格期限の通知と同じ形で並べる
- 承認者なしの承認待ちの件数

### 4.6 データアクセス

`src/hooks/usePaidLeave.js`（新設）に取得・RPC の呼び出しをまとめる。計算の純粋関数（付与日数の表・次の付与日・半日の重さ）は `src/utils/paidLeaveUtils.js` に置き、Vitest で確かめる。

---

## 5. 変えないもの

- 振休（`振休` / `振休(午前)` / `振休(午後)`）の入力と振替元の仕組み
- 帳票・日報 PDF・Excel の有給の表示（`Assignments` の title から出す）
- 残業・作業手当の承認（職長・現場管理者）

---

## 6. 進め方（段階）

1. **付与と残日数**: §3.1・3.4〜3.8・3.12・3.13（付与まわり）、管理者画面の一覧・付与の案・移行・社員の詳細。本番で移行の残日数を入れる
2. **申請と承認**: §3.2・3.3・3.9・3.10、「自分の有給」（作業員画面・管理者画面）、日報画面の表示
3. **通知と表示**: §3.11（催促の `pg_cron` を含む）、配置表・工程表の申請中の表示、ホームの通知
4. **管理簿**: 画面と Excel

各段階の DB はローカルのテスト用クラスタで SQL のテストを通してから本番に適用する。

## 7. 確認すること（テスト）

- 付与日数の表: 正社員・週 4〜1 日・週 30 時間以上のパート、勤続の境目（6 か月ちょうど、6.5 年以上）
- 消化の順番: 古い付与分から割り当て、期限切れの分に割り当てないこと。取り消しで戻ること
- 使える残り: 承認待ちを引いて判定し、事前の申請を止めること。日報からは止めずに `insufficient_balance` が立つこと
- 2 段の承認: 1 段目の承認で 2 段目の承認待ちになり、2 段目の承認で配置表に入ること。承認者でない人・事務が代理で承認できないこと（承認者なしのときだけ事務・管理者が通る）
- 日報との同期: 日報から入れる・外す・同じ内容で再保存する、のそれぞれで申請が正しく作られ・取り下げられ・増えないこと
- 取り消し: 本人は取得日より前だけ、事務・管理者はいつでも
- 年 5 日: `pre_system_taken_days` を足して数えること、10 日未満の付与は対象外
- 退職: 退職日以後の申請が止まり、残りが 0 になり、管理簿に「退職で消えた日数」が出ること
- 配置表から事務・管理者が入れた有給: 承認待ちの申請ができ、`requested_by` が入れた人になり、上長の承認を通ること（P3）
- 公開用の工程表（`get_public_schedule`）に申請中が出ないこと（P4）
- RLS: 作業員が他人の付与・申請を読めないこと、表を直接書けないこと

## 8. 残るリスク

- 旧来の「【会社】有給」の共通現場に付けた過去の記録は申請に結びつかない。移行の残日数で吸収する（L6）。使い始めの日より前の分は残日数の計算に使わない
- 日報のオフライン下書きは休みを載せない（`useWorkerLeave.js`）ので、同期のトリガーはオンラインの保存だけで動く。今の作りのまま
- 付与の案を確定し忘れると残日数が増えない。ホームの通知に「付与の案が残っている人の数」を足すかは実装時に判断する

## 9. 見つけたドキュメントとコードの食い違い

- 調べた範囲では見つからなかった

## 10. 実装の記録

### 第 1 段階（付与と残日数。2026-12-14）

マイグレーション `20261215000000_paid_leave_grants.sql`、DB のテスト `scripts/test-paid-leave-db.py`（6 項目）。

- 表: `paid_leave_grants`・`paid_leave_adjustments`、設定 `system_settings.paid_leave_obligation_alert_months`（既定 3）。RLS は読むのが本人と事務・管理者、書くのは RPC だけ
- RPC: `save_paid_leave_grant`（付与の確定・外す・手で追加・移行）、`add_paid_leave_adjustment`（手での修正）、
  `get_paid_leave_balances`（付与分ごとの残り。状態は active / future / expired / resigned）、`get_paid_leave_obligations`（年 5 日）、
  `count_assignment_paid_leave_days`（移行の案）
- 画面: 管理者画面の「従業員」タブの中に「有給」（`src/components/tabs/PaidLeaveTab.jsx`）。一覧（雇用区分・部署で絞り込み）・付与の案・移行・社員の詳細（付与分ごとの残り、修正の履歴、手での修正、付与を手で追加）
- 純粋関数 `src/utils/paidLeaveUtils.js`（付与日数の表・付与日・付与の案・残日数のまとめ）、データアクセス `src/hooks/usePaidLeave.js`

設計から変えた点・決めた点:

1. 付与日数の表は画面（`paidLeaveUtils.js`）だけに持つ。DB は案を計算しないため、確定したときの根拠を `basis`（雇用区分・週の所定・勤続月数・案の日数）に残す（§3.8 の「DB の両方に持つ」は不要にした）
2. 付与の案は「記録した最後の付与日より後」に来る付与日を出す。外した付与も記録として数える。付与の記録が 1 つもない人には、最新の付与日 1 つだけを出す（それより前は移行で入れる）
3. 案の日数を直して確定するときは理由を必須にし、`note` に残す（`source` は `auto` のまま。案の日数は `basis.proposed_days`）
4. 同じ社員・同じ付与日の記録は 1 つだけ。付与の記録は直さず、手での修正で増減する
5. `count_assignment_paid_leave_days` は社員ごと（付与の期間が人で違うため）
6. 年 5 日の対象は、修正を足す前の付与日数が 10 日以上の付与
7. 退職した人の付与分は、退職日より前に期限が来ていたら「時効」、退職日に有効だったら「退職で消えた」にする
8. 退職日が決まっている人には、退職日以後の付与日の案を出さない
9. 年 5 日は付与の期間が重なる人もいるので、一覧には期間ごとに（期限の早い順に）出す
10. 付与の状態・種類・残日数の状態は `constants.js` の `PAID_LEAVE_GRANT_STATUS` / `PAID_LEAVE_GRANT_SOURCE` / `PAID_LEAVE_BALANCE_STATE`

第 1 段階だけでは、取った有給（申請・日報）は残日数から引かれない（`used_days` は 0）。第 2 段階で `paid_leave_usages` から数える。

### 第 2 段階（申請と承認。2026-12-14）

マイグレーション `20261215010000_paid_leave_requests.sql`、DB のテスト `scripts/test-paid-leave-requests-db.py`（10 項目）。

- 表: `paid_leave_requests`・`paid_leave_request_steps`・`paid_leave_usages`。RLS は、事務・管理者は全件、ほかは自分の申請と自分が承認者に入っている申請だけ。書くのは RPC と同期トリガーだけ
- RPC: `request_paid_leave`・`decide_paid_leave`・`withdraw_paid_leave`・`cancel_paid_leave`、承認待ちの一覧 `get_paid_leave_approval_queue`、使える残り `get_paid_leave_available`
- 配置表との同期: `Assignments` の AFTER INSERT / DELETE / UPDATE OF title, date, workerId, projectId トリガー（`sync_paid_leave_from_assignment`）。
  `save_worker_day_leave` は、種別と振替元が同じ行を残すように直した（同じ内容の再保存で申請が増えない）
- `get_paid_leave_balances` は消化を引き、`get_paid_leave_obligations` は承認済みの申請を数えるように直した
- 画面: 「自分の有給」（`src/components/paidLeave/MyPaidLeave.jsx`。作業員画面のヘッダーの「有給」、管理者画面のヘッダーの「自分の有給」から開く）、
  管理者画面「従業員」›「有給」に「申請」（承認者なしの承認待ちを代わりに決める・取り消し）、日報の「この日の休み」に使える残りと申請の状態

設計から変えた点・決めた点:

1. `paid_leave_requests.assignment_id` は外部キーにしない（行を消したとき、同期トリガーより先に SET NULL が走って結びつきが分からなくなるため）
2. 承認者が退職した段も、事務・管理者が代わりに決められる（承認者なしと同じ扱い。そのままだと誰も決められないため）
3. 自分の申請は自分では決められない（事務・管理者が自分の申請を代わりに承認することも止める）
4. 事前の申請は今日以後の日だけ。過ぎた日は日報から入れる
5. 承認したときに残りが足りなければ、足りない分を最後の付与分に載せる（その付与分の残りがマイナスになり、足りないことが見える）。有効な付与分がなければ消化は記録しない
6. 申請の source は「入れた人が本人（`current_employee_id()`）なら `daily_report`、ほかの人なら `admin`」で決める（担当者兼作業員が日報から入れた自分の有給は `daily_report`）
7. 同じ日・同じ時間帯の申請があるときに配置表の行が入ったら、新しく作らずその申請に結びつける
8. 本人が日報から承認済みの有給を消せるのは取得日より前だけ（取得日以後は止める）。配置表・日報から消した承認済みの有給は `cancelled`（理由「配置表・日報から消した」）
9. 行を消して取り下げ・取り消しになった申請（`ended_by_removal`）は、同じ人・同じ日・同じ時間帯の行が入り直したら元の状態（承認待ち・承認済み）に戻す。
   配置表の「元に戻す」・切り取り→貼り付けは行を新しい ID で入れ直すため。`withdraw_paid_leave`・`cancel_paid_leave` で明示的に終えた申請は戻さない
10. `system_settings.paid_leave_requests_start_on`（マイグレーションを流した日）より前の日の有給の行は申請にしない。
   システムより前の記録を配置表で動かしても申請が生まれないように。それより前の消化は移行の残日数に含める
11. 終日と半日が重なる申請は作らない。配置表・日報から入れた行と時間帯が重なる承認待ちの事前の申請（行なし）は取り下げて置き換え、
   承認済み・行のある申請と重なるときは行を入れるのを止める

通知（LINE WORKS）・配置表と工程表の「有給（申請中）」の表示・ホームの通知は第 3 段階。

### 手で追加した付与・手での修正を消す（2026-12-14。本番適用済み）

マイグレーション `20261216000000_paid_leave_delete_manual.sql`。DB のテストは `scripts/test-paid-leave-requests-db.py`（11 項目）に足した。

- 社員の詳細パネル（従業員 › 有給）で、手で追加した付与（`source = 'manual'`）と、手での修正の履歴の各行にごみ箱のボタンを付けた。事務・管理者だけ
- RPC: `delete_paid_leave_grant`（その付与分の修正も一緒に消す）・`delete_paid_leave_adjustment`（消すと付与日数がマイナスになる修正は消せない）
- その付与分から引いていた承認済みの有給は、取得日の順にほかの付与分から引き直す（`_reallocate_paid_leave_requests`）

設計から変えた点: §3.1 の「付与の記録は消さない」に対し、手で追加した付与と手での修正は、入れ間違いを直すために消せるようにした（ユーザーの指示）。
自動の案・移行の付与は消せない（外す・手での修正で直す）。消した記録は残らない。

### 有給を従業員タブの中へ（2026-12-14）

- 管理者画面の上の「有給」タブをなくし、「従業員」タブの中に「名簿」「有給」の切り替えを置いた（`src/components/tabs/EmployeesSection.jsx`。ユーザーの指示）
- 直接開くリンクは `?tab=workers&sub=paid_leave`。前の `?tab=paid_leave` も同じところを開く

### 第 3 段階（通知と表示。2026-12-16。DB と `lineworks-dispatch` は本番に適用済み）

マイグレーション `20261217000000_paid_leave_notifications.sql`。DB のテストは `scripts/test-paid-leave-notify-db.py`（10 項目）。

- 通知（§3.11）: `notification_outbox.kind` に `paid_leave_pending` / `approved` / `rejected` / `cancelled` / `reminder` / `withdrawn` を足した
  - 申請の 1 段目は `paid_leave_request_steps` の遅延の制約トリガー（コミット時に動く）で送る。段がすべて入ってから「1/2 段目」と書くため
  - 次の段へ進んだ・承認・却下・取り消し・取り下げは `paid_leave_requests` の更新のトリガーで送る
  - 配置表の行を消して取り消し・取り下げになった申請が、「元に戻す」などで元に戻ったとき（`ended_by_removal`）は、取り消し・取り下げを知らせた相手にだけ知らせる（取り消し → 「有給の取り消しを元に戻しました」、取り下げ → もう一度承認待ちの通知）
  - 前日の催促は `pg_cron` の `paid-leave-reminder`（毎日 0:00 UTC = 9:00 JST）。1 件につき 1 回
  - 通知を入れられなくても申請そのものは止めない（WARNING だけ）
- `lineworks-dispatch`: 事務・管理者あての有給の通知のリンクを `?tab=workers&sub=paid_leave` にした（Edge Function のデプロイが要る）
- 設定（LINE WORKS の承認通知）の説明と、送信の記録の種類名に有給を足した
- 配置表（管理者画面）・工程表（ログインして見るときだけ）: 承認待ちの有給を薄く・点線で重ねる
  - 配置表に行のある申請（日報・配置表から入れた）は、その行を薄くして「（申請中）」と付ける
  - 行のない事前の申請は「有給（申請中）」を足して出す。マウスを載せると何段目の誰の承認待ちかが出る
  - 配置表で事務・管理者が社員に有給を入れると「有給は承認待ちの申請になります（承認者：〇〇 → 〇〇）」と出す。入らなかったとき・申請を始めた日より前の日だけのときは出さない
- ホーム: 「あなたが決める有給の承認待ち」「承認者のいない有給の承認待ち」「年 5 日に届いていない人」（期限まで `paid_leave_obligation_alert_months` か月を切った人。期限の近い順。`get_paid_leave_obligations()` が今の期間しか返さないので、期限を過ぎた人は出ない）を出す。ヘッダーの「自分の有給」に自分が決める件数、「従業員」に承認者なしの件数のバッジ。5 分おきと「自分の有給」を閉じたときに取り直す

設計から変えた点:
- §3.11 の `paid_leave_cancelled` は「本人が取り消したとき → 承認した人たち」だけだったが、事務・管理者が取り消したときは本人に知らせるようにした
- §3.11 に無い `paid_leave_withdrawn` を足した。承認待ちのまま取り下げられたとき（本人・配置表で消した・別の時間帯を入れた）、承認待ちを知らせた段の承認者（いなければ事務・管理者）に送る。承認待ちを知らせていない申請では送らない
- §3.11 の宛先は `recipient_type = 'worker'` としていたが、本人の `Workers.lineworks_user_id` が空のときは、結びついた担当者（`office_staff`）あてにして担当者の ID を使う（送信側は `worker` あてでは担当者の ID を見ないため）
- §4.4 の「クリックすると管理者には申請の詳細を出す」は、マウスを載せたときの説明（何段目の誰の承認待ちか）にした。行のない申請はセルの中の表示だけで、クリックしても今までどおりそのセルに予定を入れる画面が開く

### 第 4 段階（管理簿。2026-12-16。main にマージ済み）

DB の変更はない（今ある付与・修正・残日数・承認済みの申請を読むだけ）。

- 管理者画面「従業員 › 有給 › 管理簿」（`src/components/paidLeave/PaidLeaveLedger.jsx`）: 社員と基準日の年を選んで見る。確定した付与がある社員だけを出す（退職した人も出す）
- 組み立ては `src/utils/paidLeaveLedger.js`（画面と Excel で同じもの）、Excel は `src/utils/paidLeaveLedgerExport.js`（全員分を 1 ファイル・1 人 1 シート。ファイル名 `年次有給休暇管理簿_<年>.xlsx`）
- 基準日（付与日）ごとに 1 行: 年 5 日の期限（10 日以上の付与だけ。ほかは「対象外」）・有効期限・区分・付与日数・手での修正・取得日数・取得日（時季。半日を含む）・残日数・時効で消えた日数・退職で消えた日数。Excel では日数の列は数値で入れる
  - 取得日は、基準日から 1 年の間に取得日がある承認済みの申請（ページを分けて全件読む）。使い始める前に取った日数（`pre_system_taken_days`）は「使い始める前に N 日」として先頭に出し、取得日数に足す
  - 今日（出力日）より後の承認済みは「（予定）」と付けて出し、取得日数には足さない
  - 基準日から 1 年の期間がほかの付与と重なる行（移行の付与と入社日基準の付与など）は、同じ取得日が両方に出る（年 5 日の数え方と同じ）ので、区分の下に注記を出す
  - 残日数・消えた日数は `get_paid_leave_balances()` の今日時点の値（消化は古い付与分から引くので、取得日の期間とは別の付与分から引かれていることがある）

設計から変えた点:
- §4.1 の「年度を選んで表示」は、基準日（付与日）の年で選ぶようにした（付与日が人ごとに違うため、会計年度ではなく付与ごとにまとめる）
- L11 の「取り消し・却下も状態として残す」は DB の記録のことで、管理簿の取得日には承認済みだけを出す（取得していない日を管理簿に載せないため）
