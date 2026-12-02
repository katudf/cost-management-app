# 現場管理者による残業承認の分離 設計書

- 作成日: 2026-12-02
- 状態: §1.1 の論点は 2026-12-02 にユーザーが推奨案で決定済み。実装済み（2026-12-02。`supabase/migrations/20261202000000_site_manager_overtime_approval.sql`。
  実装で変えた点・足した点は §9）。**マイグレーションは本番に未適用**。画面は列が無い DB でも今までどおり動くが、工事基本設定で現場管理者を保存するとエラーになるので、マイグレーションを先に入れる
- きっかけ: 元請けの現場で「管理側と作業員側で残業申請を分けてほしい」という要望があった
- 根拠: リポジトリのマイグレーション（2026-12-02 時点の最新 `20261130000000_early_overtime_conditions.sql`）と画面のコード
- 関連: `docs/specs/daily-report-db-hardening.md`（承認の RPC・RLS の今の形）、`docs/specs/early-overtime-travel.md`（条件外の早出の承認）

---

## 1. 目的と決めたこと

今は、残業の承認者は現場ごとに 1 人だけです（`Projects.foreman_worker_id` の担当職長）。職長がその現場の全員の残業を承認しています。
元請けの現場では、管理側（現場管理者）の残業と作業員側の残業を、別の人が承認できるようにする。

- 工事基本設定に「現場管理者」を 4 枠追加する
- 1 番目の人が管理者の残業の承認者、2〜4 番目の人が申請者になる
- 管理者以外の作業員の残業は、今までどおり職長が承認する

### 1.1 ユーザーと決めたこと（2026-12-02、すべて推奨案で決定）

| # | 論点 | 決定 |
|---|---|---|
| Q1 | 管理者の選び方 | 作業員マスタ（`Workers`）から選ぶプルダウンにする。名前の手入力にはしない（申請は日報から作られ、承認できる人かは作業員 ID で判定するため） |
| Q2 | 管理者 1 番目の人の残業 | 本人が承認する（自己承認）。今の職長と同じ扱い |
| Q3 | 承認できる範囲 | 完全に分ける。職長は管理者の残業を承認できない。管理者 1 番目の人は作業員の残業を承認できない。事務・管理者（admin / office）はどちらも承認できるまま |
| Q4 | 管理者が 0 人の現場 | 今と同じで、職長が全員の残業を承認する。1 番目が空いた状態は作らせない（入力した枠を上に詰める。DB にも制約を入れる） |
| Q5 | 職長との兼任 | できないようにする。管理者 4 枠の中での重複もできないようにする（画面と DB の両方） |
| Q6 | 設定を変えたときの承認待ち | 承認するときの設定で振り分ける。申請に振り分け先は保存しない。承認済みの記録（`approved_by`）はそのまま残る |
| Q7 | 作業手当の承認 | 対象にしない。今のまま職長が全員分を承認する |
| Q8 | 管理者 1 番目の人の権限 | 「管理者の残業の承認」だけにする。職長のほかの権限（進捗・協力業者の入力、作業項目の追加、作業手当の承認）は渡さない。`is_declared_foreman` には手を入れない |
| Q9 | 帳票・Excel | 形は変えない。承認サインには承認した人の名前（`approved_by`）が今までどおり入る |
| Q10 | プルダウンに出す人 | 退職していない人を全員出す。区分が「管理」（`WORKER_TYPE.MANAGER`）の人をグループにして上に並べる |
| Q11 | 申請する人への表示 | 残業の理由の入力欄の近くに「承認者：〇〇」と 1 行出す |

### 1.2 承認の振り分け

| 申請者（`OvertimeApprovals.worker_name`） | 承認できる人 |
|---|---|
| 現場管理者 1 番目 | 本人（自己承認）／事務・管理者 |
| 現場管理者 2〜4 番目 | 管理者 1 番目／事務・管理者 |
| それ以外の作業員 | 担当職長／事務・管理者 |
| （管理者が 0 人の現場）全員 | 担当職長／事務・管理者（今と同じ） |

職長が未設定で、管理者も 0 人の現場の扱いは今と変えない。

---

## 2. 今の仕組み（2026-12-02 時点）

- 残業申請は「現場 × 日 × 作業員名」で 1 件（`OvertimeApprovals`、`UNIQUE (project_id, worker_name, date)`）。
  日報を保存すると、DB 関数 `save_daily_report` が同じトランザクションの中で作る・直す・消す
- `OvertimeApprovals` には `worker_id` が無い。申請者は `worker_name` だけで持っている
- 承認は DB 関数 `approve_overtime`（最新の定義は `20261120030000_daily_report_enforce.sql`）。
  通すのは「`is_office_or_admin()`」か「作業員の個人アカウントで、`is_declared_foreman(現場, 作業員ID, 作業員名)` が真」のとき
- 作業員が `OvertimeApprovals` を読めるのは「自分の申請」と「`my_foreman_project_ids()` の現場の申請」だけ
  （ポリシー `overtime_approvals_select_worker`、`20261120020000_daily_report_rls_tighten.sql`）
- 作業員は `Projects` の基表を読めない。金額を含まないビュー `projects_directory` を読む（最新の定義は `20261130000000_early_overtime_conditions.sql`）
- 画面: 作業員画面（`WorkerApp.jsx`）で、職長が今の現場を開いたときだけ「承認待ちの時間外」の一覧を出す。
  一覧は `fetchPendingApprovals(職長の現場ID)`（`src/lib/overtimeApprovals.js`）で取る
- 管理画面（`AdminApp.jsx`）には、残業を承認する画面は無い。事務・管理者の承認は DB の権限としてあるだけ

---

## 3. DB の変更（マイグレーション 1 本）

### 3.1 列

`Projects` に 4 列を足す。今の `foreman_worker_id` と同じ形にそろえる。

| 列 | 型 | 意味 |
|---|---|---|
| `site_manager_1_worker_id` | `bigint NULL REFERENCES "Workers"(id) ON DELETE SET NULL` | 現場管理者 1 番目（残業の承認者） |
| `site_manager_2_worker_id` | 同上 | 現場管理者 2 番目（申請者） |
| `site_manager_3_worker_id` | 同上 | 現場管理者 3 番目（申請者） |
| `site_manager_4_worker_id` | 同上 | 現場管理者 4 番目（申請者） |

配列の列や別テーブルにはしない。理由は 2 つ。
「4 名」と決まっていて、外部キーと CHECK 制約をそのまま書けるため。
今の `foreman_worker_id` と同じ読み方で、画面・ビュー・関数を直せるため。

### 3.2 制約

- **上詰め**: 2 番目以降に人がいるなら、それより上の枠は空けない
  ```sql
  CHECK (
    (site_manager_2_worker_id IS NULL OR site_manager_1_worker_id IS NOT NULL) AND
    (site_manager_3_worker_id IS NULL OR site_manager_2_worker_id IS NOT NULL) AND
    (site_manager_4_worker_id IS NULL OR site_manager_3_worker_id IS NOT NULL)
  )
  ```
- **重複なし・職長と兼任なし**: 職長と管理者 4 枠の、NULL でない値がすべて違う人であること。
  CHECK 1 本で書く（5 列の組み合わせの `<>` を並べるか、`array_remove(ARRAY[...], NULL)` の要素数と `DISTINCT` 後の要素数を比べる不変関数を使う）
- `ON DELETE SET NULL` だけだと、1〜3 番目の人を消したときに上詰めの制約に引っかかって削除が失敗する。
  作業員の削除の前に、その人を管理者の枠から外して上に詰め直すトリガー（`workers_unset_site_manager_before_delete`）を置く（§9）

### 3.3 判定用の関数

`is_declared_foreman` には手を入れない（Q8）。新しく作るのは次の 3 つ。どれも `SECURITY DEFINER`・`STABLE`・`search_path` 固定で、`authenticated` にだけ実行を許す（今の `is_project_foreman` と同じ作り）。

1. `is_site_manager_member(p_project_id bigint, p_worker_name text) RETURNS boolean`
   - 申請者名 `p_worker_name` が、その現場の管理者 1〜4 番目のだれかの `Workers.name`（`btrim` で比べる）と同じなら真
   - 申請に `worker_id` が無いため、名前で照らし合わせる。作業員マスタの名前には UNIQUE 制約が無い。
     同じ名前の人が 2 人いて、片方だけが管理者のときは、もう片方の申請も管理者側に振り分けられる（§7）
2. `is_site_manager_approver(p_project_id bigint, p_worker_id bigint, p_worker_name text) RETURNS boolean`
   - 承認しようとしている人が、その現場の管理者 1 番目なら真
   - 判定のしかたは `is_declared_foreman` にそろえる（ID が 1 番目の列と同じで、名前もその作業員の名前と同じ）
3. `my_site_manager_approver_project_ids() RETURNS bigint[]`
   - ログイン中の作業員が管理者 1 番目になっている現場の ID の配列。RLS で使う（`my_foreman_project_ids()` と同じ作り）

### 3.4 `approve_overtime` の判定

今の「職長なら通す」を次に変える。そのほかの処理（見た値との競合チェック `PT409` など）は変えない。

```
v_is_manager_app := is_site_manager_member(現場, 申請の worker_name)
通すのは:
  is_office_or_admin()
  OR (作業員の個人アカウント AND (
        (v_is_manager_app     AND is_site_manager_approver(現場, 承認者ID, 承認者名))
     OR (NOT v_is_manager_app AND is_declared_foreman(現場, 承認者ID, 承認者名))
  ))
```

- 管理者 1 番目の人自身の申請は `v_is_manager_app` が真で、承認者も本人なので通る（Q2 の自己承認）
- 管理者が 0 人の現場は `v_is_manager_app` が必ず偽になり、今と同じく職長だけが通る（Q4）
- 振り分けは承認する時点の `Projects` の値で決まる（Q6）

### 3.5 RLS

ポリシー `overtime_approvals_select_worker` の条件に、管理者 1 番目の人が自分の現場の管理者の申請を読める条件を足す。

```sql
btrim(worker_name) = (SELECT public.current_worker_name())
OR (project_id = ANY ((SELECT public.my_foreman_project_ids())::bigint[])
    AND NOT public.is_site_manager_member(project_id, worker_name))
OR (project_id = ANY ((SELECT public.my_site_manager_approver_project_ids())::bigint[])
    AND public.is_site_manager_member(project_id, worker_name))
```

職長の読める範囲から管理者の申請を外すのは、Q3 で「完全に分ける」と決めたため。
実装では、行ごとに `is_site_manager_member` を呼ばないよう、自分が職長か管理者 1 番目の現場の管理者を「現場ID:名前」の配列で 1 回だけ求める `my_site_manager_member_keys()` と比べている（§9）。
`WorkAllowanceApprovals` のポリシーは変えない（Q7）。

### 3.6 ビュー `projects_directory`

作業員画面は `projects_directory` から現場を読む。4 列を足して作り直す（`CREATE OR REPLACE VIEW` の末尾に足す。今の列の並びは変えない）。
作業員の ID は金額ではないので、作業員に見せてよい。

---

## 4. 画面の変更

### 4.1 工事基本設定（`src/components/tabs/MasterTab.jsx`）

- 「担当職長」の下に「現場管理者」の欄を足し、プルダウンを 4 つ縦に並べる
  - 1 番目のラベルは「1（残業の承認者）」、2〜4 番目は「2」「3」「4」とする
  - 説明を 1 行出す: 「設定すると、ここに入れた人の残業は 1 番目の人が承認します。それ以外の人の残業は担当職長が承認します。」
- プルダウンの中身（Q10）
  - 退職していない人（`!w.resignation_date`）を全員出す
  - `<optgroup label="管理">` に `worker_type === WORKER_TYPE.MANAGER` の人を、`<optgroup label="その他">` にそれ以外の人を入れる
  - 職長に選んだ人と、ほかの枠で選んだ人は `disabled` にする（Q5）
  - 設定済みの人が退職していても、その枠では今の値を出す（選び直すまで消えないように）
- 保存（Q4）
  - 枠を空にしたら、下の枠を上に詰めてから保存する（たとえば 2 番目を空にしたら 3・4 番目が 2・3 番目になる）
  - 職長を、すでに管理者に入っている人へ変えようとしたら、保存せずに `showToast(..., 'error')` で知らせる
- 保存は `src/hooks/useProjects.js` に `handleSiteManagersChange(projectId, workerIds[])` を足して行う。
  `handleForemanChange` と同じく、先に画面を書き換え、失敗したら元に戻す。4 列を 1 回の `update` でまとめて書く（上詰めの制約に途中で引っかからないため）

### 4.2 作業員画面（`src/WorkerApp.jsx`）

- 判定を 2 つ足す
  - `isSiteManagerApprover`: 今の現場の `site_manager_1_worker_id` がログイン中の作業員
  - `isSiteManagerMember(project, workerName)`: 名前が管理者 1〜4 番目のだれかと同じ（§3.3 の 1 と同じ考え方を画面にも置く）
- 承認待ちの一覧
  - 職長の一覧は、管理者の申請を外して出す。RLS で外れるが、管理者 0 人の現場との混在を考えて画面でも外す
  - 管理者 1 番目の人には、今の現場を開いたときに「承認待ちの時間外（管理者）」の一覧を出す。
    見た目と承認ボタンの動きは職長の一覧と同じにして、部品を分けて使い回す
  - 日付のまとめにある「承認待ちが N 件あります」の表示も、管理者 1 番目の人に出す
  - 作業手当の一覧は職長だけのまま（Q7）。管理者 1 番目の人には出さない
- `src/lib/overtimeApprovals.js`
  - `fetchPendingApprovals(projectIds)` に、「管理者の分だけ」「管理者以外だけ」を選ぶ引数を足す。
    名前の照らし合わせは、引数で渡した現場の管理者の名前の一覧で行う
  - 承認は今の `approveOvertime` をそのまま使う（判定は DB 側）
- 申請する人への表示（Q11）
  - 残業の理由の入力欄の近くに「承認者：〇〇」と 1 行出す
  - 管理者 1〜4 番目の人には 1 番目の人の名前を、それ以外の人には職長の名前を出す。管理者 1 番目の人本人には「承認者：自分（自己承認）」と出す
  - 承認者がいない（職長が未設定で、管理者でもない）ときは「承認者：未設定」と出す

### 4.3 変えないもの

- 帳票（`src/utils/overtimeReportUtils.js`）・Excel 出力（`src/utils/excelExportUtils.js`）（Q9）
- 承認されたときのお知らせ（`src/lib/approvalNotices.js`）
- 作業手当の承認（`src/lib/workAllowanceApprovals.js`）と、職長のほかの権限（Q7・Q8）
- 管理画面のダッシュボードの職長の表示（`AdminApp.jsx`）

---

## 5. 進め方

1. マイグレーション（§3）を作る。今の画面は新しい列を使わないので、マイグレーションだけ先に入れても今までどおり動く
2. 型（`src/types/supabase.ts`）を生成し直す
3. 工事基本設定（§4.1）
4. 作業員画面（§4.2）
5. ドキュメントを直す: `docs/design.md`（承認の説明）、`docs/specs/database.md`（`Projects` の列）、
   `src/lib/overtimeApprovals.js` 冒頭のコメント（§8）

マイグレーションは、`daily-report-db-hardening.md` の M1〜M4 が本番に入っていることが前提（`approve_overtime` と RLS の最新の形を書き換えるため）。
本番に入れる前に、本番の `approve_overtime` と `overtime_approvals_select_worker` がリポジトリと同じかを確かめる。

---

## 6. 確認すること（テスト）

DB（`scripts/test-daily-report-hardening-db.py` と同じやり方で、作業員の個人アカウントで試す）

- 管理者 0 人の現場: 職長が全員の残業を承認できる（今と同じ）
- 管理者ありの現場:
  - 管理者 1 番目の人が、2〜4 番目の人の申請と自分の申請を承認できる
  - 管理者 1 番目の人が、作業員の申請を承認できない
  - 職長が、管理者の申請を承認できない。読めもしない
  - 管理者 2〜4 番目の人は、どの申請も承認できない（自分の申請を読むことはできる）
  - 事務・管理者は、どちらの申請も承認できる
- 制約: 1 番目を空けた保存、職長と兼任、4 枠の中での重複が、どれも DB で止まる
- 設定を変えたあと: 承認待ちが新しい承認者の一覧に移る。承認済みの `approved_by` は変わらない

画面（Vitest / Playwright）

- 工事基本設定: 上詰め、選べない人のグレー表示、職長と兼任しようとしたときのエラー表示
- 作業員画面: 職長と管理者 1 番目の人で、一覧の中身が分かれる。「承認者：〇〇」が正しく出る

---

## 7. 残るリスク

- **同じ名前の作業員**: 申請は名前でしか持っていないので、同じ名前の人が 2 人いると振り分けを取り違える。
  作業員マスタに同じ名前の人がいないことを前提にする（今の職長の承認も、作業員の個人ログインも、同じ前提で動いている）
- **管理者 1 番目の人が休んだとき**: 代わりに承認できるのは事務・管理者だけで、管理画面には残業を承認する画面が無い。
  当面は、工事基本設定で 1 番目の人を入れ替えて対応する（承認待ちは新しい 1 番目の人の一覧に移る）
- **名前を変えたとき**: 作業員マスタで名前を変えると、それまでの申請（古い名前）は管理者の申請として扱われなくなる。今の職長の承認と同じ制約

---

## 8. 見つけたドキュメントとコードの食い違い

- `src/lib/overtimeApprovals.js` 冒頭のコメントには「早出（定時開始前）は承認不要なので申請に含めない」とある。
  一方で、申請には `requested_early_hours` があり、作業員画面の承認一覧は「うち早出 X.XH」と出している。
  `src/utils/overtimeReportUtils.js` も「条件外の早出（作業・会社出発）」を承認が要る時間に含めている（`early-overtime-travel.md` の決定）。
  コードに合わせて、コメントのほうを直す

---

## 9. 実装で変えた点・足した点（2026-12-02）

- **作業員の削除**: §3.2 では「消すときは先に設定を外す」としていたが、作業員マスタの画面から削除できる（`useWorkers.js`）ため、
  削除の前に管理者の枠から外して上に詰め直すトリガー `workers_unset_site_manager_before_delete` を足した
- **振り分けの部品**: §4.2 では `fetchPendingApprovals` に引数を足すとしていたが、取得はそのままにして、
  振り分けの判定を `src/utils/siteManagers.js`（`splitApprovalsBySiteManager` / `resolveOvertimeApprover` など。テストは `siteManagers.test.js`）にまとめた
- **作業員画面の名簿**: 作業員画面の `workers` は退職者と事務の人を除いているので、振り分け（名前の照らし合わせ）には名簿の全員（`workerDirectory`）を使う
- **職長の変更**: 管理者に入っている人を職長に選ぼうとしたときも、保存せずにエラーを出す（プルダウンでもその人は選べない）
- **残業の理由の欄**: 見出しの「職長の承認が必要」を「承認が必要」に、下の説明を「承認者：〇〇」と「送信すると承認者へ承認申請されます。」に変えた。
  管理者 1 番目の本人には「承認待ちの一覧から自分で承認してください。」と出す
- **DB のテスト**: `scripts/test-site-manager-overtime-db.py`（`python scripts/test-site-manager-overtime-db.py --port <検証用の port>`）。
  `test-daily-report-hardening-db.py` と同じ土台（M1〜M4）の上に流し、§6 の DB の項目と削除のトリガーを確かめる（2026-12-02 に 21 件通過）。
  土台に `20261130000000` を入れていないので、`projects_directory` の作り直しに要る 2 列だけを足している
- **RLS の振り分け**: §3.5 の `is_site_manager_member` を行ごとに呼ぶ形は、申請が増えると遅くなるので、`my_site_manager_member_keys()`（配列を 1 回だけ求める）と比べる形にした
- **未確認**: 本番の `approve_overtime` と `overtime_approvals_select_worker` がリポジトリと同じか（§5）。作業員画面での承認の操作（検証用の DB とログインが要る）

