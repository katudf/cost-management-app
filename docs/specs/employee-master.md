# 社員マスタの整理（Workers を社員マスタにする） 設計書

- 作成日: 2026-12-14
- 状態: §1.1 の論点は 2026-12-14 にユーザーと決定済み（すべて推奨案）。DB と画面の一部を実装（2026-12-14、ブランチ `feat/employee-master`。§9）。本番には未適用・未マージ
- きっかけ: 有給管理（`docs/specs/paid-leave.md`）と組織表（`docs/specs/organization-chart.md`）を作るにあたり、
  「社員が誰か」を 1 つの表で引けるようにする必要がある。今は人の情報が `Workers` と `office_staff` に分かれ、
  `office_staff` にしかいない人（役員・パート、2026-12-14 時点で 4 人）がいる
- 根拠: リポジトリのマイグレーション（2026-12-14 時点の最新 `20261210090000_cert_expiry_lineworks_digest.sql`）と画面のコード
- 関連: `docs/specs/organization-chart.md`（この上に作る）、`docs/specs/paid-leave.md`（その上に作る）、
  `docs/specs/worker-login.md`（作業員の個人ログイン）、`docs/specs/subcontractors.md`（下請けの作業員も `Workers` にいる）

作る順番は **①この設計書 → ②組織表 → ③有給管理**。

---

## 1. 目的と決めたこと

`Workers` を「社員マスタ」とし、会社の人は全員そこにいる状態にする。`office_staff` は「管理者画面にログインする権限」の情報として残し、
`worker_id` で社員につなぐ。表を 1 つに作り直すことはしない。

### 1.1 ユーザーと決めたこと（2026-12-14）

| # | 論点 | 決定 | 理由 |
|---|---|---|---|
| E1 | 社員マスタをどの表にするか | `Workers` にする。`office_staff` にしかいない人も `Workers` に区分「事務」で登録する（`show_in_assignment = false`） | 入社日（`hireDate`）・退職日・資格・日報・有給の取得記録（`Assignments`）がすべて `Workers` 側にある |
| E2 | 2 つの表を 1 つに作り直すか | 作り直さない。`office_staff.worker_id`（→ `Workers`）を足してつなぐ | `office_staff` はロール判定（`is_admin()` / `is_office_or_admin()`）と見積（`staff_id` / `approver_staff_id` / `approved_by`）の参照先で、作り直すと見積・RLS・ログインの全面改修になる |
| E3 | 登録・変更・退職の操作 | 1 つの画面にまとめる。その中で「作業員画面を使う」「管理者画面を使う（ロール）」を選ぶ | 同じ人を 2 か所で登録・削除する手間と食い違いをなくす |
| E4 | 雇用区分 | `Workers` に雇用区分（正社員／パート・アルバイト／役員）と週の所定労働日数・時間を足す | 有給の比例付与（労基法 39 条 3 項）と、役員を「有給の対象外・承認者にはなれる」と分けるため |

---

## 2. 今の仕組み（2026-12-14 時点）

- `Workers`: `id, name, kana, worker_type('作業員'|'管理'|'事務'), hireDate, resignation_date, birthDate, auth_user_id, subcontractor_id, show_in_assignment, display_order, lineworks_user_id, ...`
  - `worker_type` は仕事の種類の区分（`WORKER_TYPE`）。`CHECK (worker_type IN ('作業員','管理','事務'))`
  - 下請け会社の作業員も `subcontractor_id` 付きで同じ表にいる（`subcontractors.md`）
  - 作業員の個人アカウントは `Workers.auth_user_id`。作業員は基表を読めず、`workers_directory` / `get_my_worker()` を使う
- `office_staff`: `id, name, role, is_approver, auth_user_id, lineworks_user_id`
  - `role IN ('admin','system_admin','office','worker','viewer')`。`worker` は共有アカウント、`system_admin` は管理用の固定アカウント（id=17）
  - 同じログインが `Workers` と `office_staff` の両方に結びつく「担当者兼作業員」がある（`get_worker_login_ids().linked_staff_id`）
- 登録画面: 作業員は `WorkersTab.jsx`（`useWorkers.js`）、担当者は `StaffSettings.jsx`（`useStaffSettingsData.js`）。別々に登録・削除している

---

## 3. DB の変更（マイグレーション 1 本）

### 3.1 `Workers` に足す列

| 列 | 型 | 内容 |
|---|---|---|
| `employment_type` | text NULL | `'regular'`（正社員）／`'part_time'`（パート・アルバイト）／`'officer'`（役員）。下請けの作業員（`subcontractor_id IS NOT NULL`）は NULL |
| `weekly_work_days` | numeric(2,1) NULL | 週の所定労働日数（パートの比例付与に使う。例 3） |
| `weekly_work_hours` | numeric(4,1) NULL | 週の所定労働時間（30 時間以上なら正社員と同じ付与） |
| `paid_leave_eligible` | boolean NOT NULL DEFAULT true | 有給の対象か。役員は既定で false（会社の決まりで付与するなら true にできる） |
| `on_leave_of_absence` | boolean NOT NULL DEFAULT false | 休職中（育休・私傷病などを含む）。オン・オフだけで、期間や種類は持たない。有給の付与の案に「休職中」の印を出すためだけに使う（`paid-leave.md` P2） |

制約:
- `employment_type IN ('regular','part_time','officer')` または NULL
- `subcontractor_id IS NULL AND employment_type IS NULL` を許すのは移行期間だけ。移行（§5）が終わったら
  「自社の社員（`subcontractor_id IS NULL`）は `employment_type` 必須」の CHECK を足す（別マイグレーション）
- `employment_type = 'part_time'` のときは `weekly_work_days` 必須

定数は `src/utils/constants.js` に `EMPLOYMENT_TYPE` / `EMPLOYMENT_TYPE_LABEL` として足す（直書きしない）。

### 3.2 `office_staff.worker_id`

```sql
ALTER TABLE public.office_staff
  ADD COLUMN IF NOT EXISTS worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS office_staff_worker_id_key ON public.office_staff (worker_id) WHERE worker_id IS NOT NULL;
```

- 1 人の社員につながる担当者は 1 行まで
- `role IN ('worker','system_admin')` の行（共有アカウント・管理用アカウント）は人ではないので NULL のまま
- `worker_id` の変更は管理者（admin / system_admin）だけ。別のトリガー `trg_protect_office_staff_worker_id` で止める（§9-1）

### 3.3 「ログインしている人の社員 ID」

```sql
-- 担当者なら office_staff.worker_id、作業員の個人アカウントなら current_worker_id()
CREATE OR REPLACE FUNCTION public.current_employee_id() RETURNS bigint ...
```

組織表・有給の RLS と RPC は、この関数で本人を判定する。`current_worker_id()` は今の意味（作業員として日報を出す人）のまま変えない。

### 3.4 名簿ビュー

`workers_directory` に `employment_type` は足さない（作業員に雇用区分を見せる必要がないため）。
組織表・有給の画面で要る分は、それぞれの RPC で返す。

---

## 4. 画面の変更

### 4.1 社員の登録画面（`WorkersTab.jsx` を「社員」画面に広げる）

- 1 人の社員の編集画面に、次をまとめる
  - 基本情報（今の作業員の項目）＋ 雇用区分・週の所定労働日数／時間・有給の対象・休職中
  - 「作業員画面を使う」: 今の作業員ログインの設定（`WorkerLoginDialogs.jsx`）
  - 「管理者画面を使う」: ロールを選ぶと `office_staff` の行を作る／更新する（`worker_id` を入れる）。外すと `office_staff` の行を消す
- 一覧は「区分（作業員／管理／事務）」「雇用区分」「使う画面」で絞り込めるようにする
- 下請けの作業員は今のまま下請け会社の画面で管理し、この画面では読み取りだけにする

### 4.2 担当者の設定（`StaffSettings.jsx`）

- 共有アカウント（`role = 'worker'`）と管理用アカウント（`system_admin`）の管理だけ残す
- 人に結びつく担当者の登録・削除は §4.1 へ移す。既存の担当者の一覧には「社員：〇〇」の列を足し、未紐づけの行を目立たせる

### 4.3 変えないもの

- ロール判定（`is_admin()` / `is_office_or_admin()`）、見積の担当者・承認者（`office_staff.id` 参照）
- 作業員画面のログイン・日報・配置表の作業員の判定

---

## 5. 移行

1. マイグレーションを適用（列を足すだけ。既存の動きは変わらない）
2. `office_staff` の各行を `Workers` に結びつける（管理者が画面で選ぶ）。候補は「`auth_user_id` が同じ作業員」→「名前が同じ作業員」の順に出す
3. `office_staff` にしかいない 4 人（役員・パート）を `Workers` に「事務」で登録して結びつける（`show_in_assignment = false`）
4. 全社員の雇用区分・週の所定労働日数を入れる
5. 移行が終わったら §3.1 の必須の CHECK を足す

---

## 6. 確認すること（テスト）

- 区分「事務」で `show_in_assignment = false` の社員が、配置表・日報の作業員選択・未提出の日報（`unsubmittedReports.js`）・人工の集計に出ないこと
- 社員の画面で「管理者画面を使う」を付け外ししたとき、`office_staff` の行が作られ・消え、ロール判定が今どおり働くこと
- 見積の担当者（`staff_id`）が付いている担当者を外すときに止める（今の削除のチェックと同じ）
- `current_employee_id()` が、担当者・担当者兼作業員・作業員の個人アカウント・共有アカウントで正しい値（共有は NULL）を返すこと

---

## 7. 残るリスク

- 区分「事務」の社員を足すことで、`worker_type !== '事務'` で除外していない集計に紛れ込むおそれ。実装時に `worker_type` と `show_in_assignment` で絞っている箇所を Grep で洗い出す
- 名前で自動の候補を出すため、同姓同名がいると誤って結びつける。候補は出すだけにして、管理者が確定する

## 8. 見つけたドキュメントとコードの食い違い

- `CLAUDE.md` の主要DBテーブルの表は `office_staff` を「担当者（事務・営業）」としているが、実際には `role` に `worker`（共有アカウント）・`system_admin` もあり、人ではない行を含む

## 9. 実装の記録（2026-12-14）

ブランチ `feat/employee-master`。マイグレーション `20261214000000_employee_master.sql`、DB のテスト `scripts/test-employee-master-db.py`（5 項目）。

### 実装したもの

- §3.1 の列と制約（雇用区分の値・下請けは NULL・パートは所定日数が必須・日数/時間の範囲）、§3.2 の `office_staff.worker_id`、§3.3 の `current_employee_id()`
- 定数 `EMPLOYMENT_TYPE` / `EMPLOYMENT_TYPE_LABEL` / `EMPLOYMENT_TYPE_LIST`（`constants.js`）、純粋関数 `src/utils/employeeUtils.js`（入力の検証・役員の既定値・担当者につなぐ社員の候補）
- 作業員の編集画面（`WorkerEditModal.jsx`）に「雇用」の欄。役員を選ぶと「有給の対象」が外れる。下請けの作業員には出さない
- 従業員の一覧（`WorkersTab.jsx`）に雇用区分の印。未設定の社員は「雇用区分 未設定」と目立たせる
- 担当者の一覧（`StaffSettings.jsx`）に「社員」の列。管理者が社員を選んでつなぐ。同じログインの作業員・同じ名前の作業員を「候補」として先に出す。未設定は黄色

### 設計から変えた点

1. **担当者と社員のつなぎ替えは管理者だけ**（設計は「事務・管理者」）。`current_employee_id()` はこの列で本人を決め、組織表・有給の承認者の判定に使う。
   事務が自分の担当者の行を上長の社員につなぐと、上長として承認できてしまうため、`role`・`auth_user_id` と同じ扱いにした
2. **作業員画面のログインがある社員は、同じログインの担当者にしかつなげない**（設計になかった制約）。別人へのなりすましを防ぐ
3. ログインしていない接続（DB の直接操作・service_role）はトリガーを通す（本番での移行作業のため）
4. 担当者兼作業員（同じログインの作業員がいる担当者）は、その作業員にしかつなげない（コードレビューの指摘。`current_employee_id()` と `current_worker_id()` が別の社員を指さないようにする）
5. 担当者のログインを別のログインに付け替えたら、つないだ社員を外す（初めてログインを発行したときは外さない）。トリガーは `worker_id` と `auth_user_id` の変更で動く
6. 社員の削除に伴う外部キーの `SET NULL` はトリガーで止めない（事務も社員を削除できるため）
7. 新しく追加する社員は雇用区分を選ばないと保存できない（黙って正社員にしない）。既存の社員は「未設定」の印で入力を促す

### まだやっていないこと

- §4.1 の「管理者画面を使う」の付け外し（社員の画面から `office_staff` の行を作る・消す）と、§4.2 の「人に結びつく担当者の登録を社員の画面へ移す」。
  今は担当者の画面（設定タブ）で担当者を作り、「社員」の列でつなぐ。ログインの発行（Edge Function `manage-staff-login`）とロールの権限の規則が絡むので、別の段階にする
- §3.1 の「自社の社員は雇用区分が必須」の制約（本番で全員を入れ終えてから）
- 本番への適用と型（`src/types/supabase.ts`）の再生成。**マイグレーションを先に当ててから画面を出す**（画面が新しい列を保存するため）

### 残るリスク

- `Workers.auth_user_id` があとから変わった（作業員のログインを付け替えた）とき、つないだ担当者とのログインの一致は確かめ直さない（担当者側の付け替えは 5 で外す）。つなぎ替えは管理者だけなので、運用で気をつける
