# 組織表（部署の階層・所属・部署長） 設計書

- 作成日: 2026-12-14
- 状態: §1.1 の論点は 2026-12-14 にユーザーと決定済み。実装済み（2026-12-14、ブランチ `feat/organization-chart`。§8）。本番には未適用・未マージ
- 前提: `docs/specs/employee-master.md`（`Workers` を社員マスタにする）が先に入っていること
- きっかけ: 有給の承認は「それぞれの組織の上長」が行う（例：工事部 課長 → 工事部 部長の 2 段階）。
  今のシステムには部署・上長の情報がない
- 関連: `docs/specs/paid-leave.md`（承認者の決め方にこの表を使う）

---

## 1. 目的と決めたこと

部署の階層と、社員の所属、各部署の部署長を持つ。承認する人は、この表を下からたどって決める。
今回の利用者は有給の承認だけだが、ほかの承認（作業手当など）にも使える形にしておく。

### 1.1 ユーザーと決めたこと（2026-12-14）

| # | 論点 | 決定 | 理由 |
|---|---|---|---|
| O1 | 組織の形 | 部署は階層にする（例：工事部 ＞ 第 1 課）。承認は多段になりうる | 実際の承認が「課長 → 部長」の 2 段 |
| O2 | 所属と上長の持ち方 | 所属は 1 人 1 部署。各部署に部署長を 1 人置く。兼務は扱わない | 承認者をたどる計算に足りる最小の形。兼務は所属の表に主・副を足せば後から広げられる |
| O3 | 役職名 | 部署長に付ける表示用の名前（課長・部長など）。承認の判定には使わない | 会社ごとの呼び方の違いに左右されない |
| O4 | 承認者の決め方 | 部署の階層を下からたどり、各部署の部署長を順に承認者にする（§3） | 異動・昇格のときに所属と部署長を変えるだけで承認の流れが変わる |
| O5 | 編集できる人 | admin と office（`is_office_or_admin()`）。変更の履歴を残す | 事務が実務を回す。権限を足すのは大きな工事になる |

---

## 2. DB の変更（マイグレーション 1 本）

### 2.1 `departments`（新設）

| 列 | 型 | 内容 |
|---|---|---|
| `id` | bigint identity PK | |
| `name` | text NOT NULL | 部署名（例：工事部、第 1 課） |
| `parent_id` | bigint NULL → `departments(id)` ON DELETE RESTRICT | 親の部署。NULL は最上位 |
| `head_worker_id` | bigint NULL → `Workers(id)` ON DELETE SET NULL | 部署長。空席は NULL |
| `head_title` | text NULL | 部署長の役職名（表示用。例：課長） |
| `display_order` | integer NOT NULL DEFAULT 0 | 並び順 |
| `is_active` | boolean NOT NULL DEFAULT true | 廃止した部署は false（履歴のため消さない） |
| `created_at` / `updated_at` | timestamptz | |

- 親をたどって自分に戻る（循環）は、BEFORE INSERT/UPDATE トリガーで止める
- 子のある部署・所属者のいる部署は廃止（`is_active = false`）できない（画面と DB の両方）

### 2.2 `Workers.department_id`

```sql
ALTER TABLE public."Workers"
  ADD COLUMN IF NOT EXISTS department_id bigint REFERENCES public.departments(id) ON DELETE RESTRICT;
```

- 1 人 1 部署（O2）。部署長も、その部署に所属させる
- 下請けの作業員（`subcontractor_id IS NOT NULL`）は NULL

### 2.3 変更の履歴 `organization_change_logs`（新設）

`changed_at, changed_by(auth.uid), target_type('department'|'worker'), target_id, before jsonb, after jsonb`。
`departments` と `Workers.department_id` の更新トリガーで書く。読めるのは事務・管理者だけ。

### 2.4 承認者をたどる関数

```sql
-- 申請者の承認者を、下の段から順に返す
CREATE OR REPLACE FUNCTION public.resolve_approval_chain(p_worker_id bigint)
RETURNS TABLE (step integer, department_id bigint, approver_worker_id bigint)
```

規則（§3）をここに集める。有給の申請を作る RPC が、申請したときに呼んで結果を保存する。

### 2.5 RLS

- `departments`: SELECT は認証済みの全員（作業員画面で自分の承認者を表示するため。金額などは含まない）。INSERT/UPDATE/DELETE は `is_office_or_admin()`
- `Workers.department_id`: 今の `Workers` の書き込み権限（事務・管理者）のまま
- `organization_change_logs`: SELECT は `is_office_or_admin()`。書くのはトリガー（SECURITY DEFINER）だけ

---

## 3. 承認者のたどり方

1. 申請者の所属部署から始める
2. その部署の部署長を承認者の候補にする
   - 部署長が申請者本人なら、その段は飛ばす（自分の申請は自分で承認しない）
   - 部署長が空席（NULL）・退職済みなら、その段は飛ばす
   - 同じ人がすでに前の段の承認者なら飛ばす
3. 親の部署へ上がり、2 を繰り返す。最上位まで行ったら終わり
4. 有給の承認は **最大 2 段**（下から 2 人）までを使う。2 段に満たないときはある分だけ
5. 1 人も見つからないとき（所属なし・全段が空席・最上位の部署長本人の申請）は、承認者なしとし、事務・管理者が代わりに承認する

例:

| 申請者 | 承認の流れ |
|---|---|
| 第 1 課の作業員 | 第 1 課 課長 → 工事部 部長 |
| 第 1 課 課長 | 工事部 部長 →（その上の部署の部署長。いなければ 1 段で終わり） |
| 工事部 部長（最上位） | なし → 事務・管理者 |
| 第 1 課の作業員（課長が空席） | 工事部 部長 →（その上。いなければ 1 段） |

---

## 4. 画面

### 4.1 管理者画面「組織」（設定タブに追加。`src/components/tabs/settings/OrganizationSettings.jsx`）

- 部署の木を表示し、部署の追加・名前の変更・親の変更・並び替え・廃止ができる
- 部署ごとに部署長（社員から選ぶプルダウン。退職者は出さない）と役職名を入れる
- 部署を開くと所属者の一覧。社員を追加・別の部署へ移せる
- 「所属のない社員」を一覧の上に出す（有給の承認者が決まらないため）
- 社員を選ぶと、その人の承認の流れ（§3 の結果）をその場で表示する（設定の確かめ用）

### 4.2 社員の画面（`employee-master.md` §4.1）

- 社員の編集画面に「所属部署」のプルダウンを足す

### 4.3 データアクセス

`src/hooks/useOrganization.js`（新設）に部署の取得・保存と `resolve_approval_chain` の呼び出しをまとめる（UI から `supabase.from()` を直接呼ばない）。

---

## 5. 進め方

1. マイグレーション（§2）
2. 組織の画面（§4.1）と社員の画面の所属（§4.2）
3. 本番で部署と所属を入れる（管理者）
4. 有給管理（`paid-leave.md`）へ進む

## 6. 確認すること（テスト）

- `resolve_approval_chain` が §3 の例のとおりに返すこと（ローカル DB のテスト用クラスタで SQL のテストを書く）
- 循環する親の指定、子のある部署の廃止が止まること
- 部署長を退職させたとき、その段が飛ばされること
- 作業員アカウントが `departments` を書き換えられないこと

## 7. 残るリスク

- 所属を入れ忘れた社員は承認者なしになり、承認がすべて事務・管理者に集まる。§4.1 の「所属のない社員」の表示で防ぐ
- 兼務を後から足すときは、`Workers.department_id` を主の所属として残し、副の所属を別の表で持つ

## 8. 実装の記録（2026-12-14）

ブランチ `feat/organization-chart`。マイグレーション `20261214010000_organization_chart.sql`、DB のテスト `scripts/test-organization-chart-db.py`（6 項目）。

### 実装したもの

- §2 の表・列・履歴・`resolve_approval_chain()`・RLS。整合性はトリガー `check_department_integrity`（循環・廃止した部署の下に置く・使われている部署の廃止・下請けの部署長）と
  `check_worker_department`（廃止した部署への所属）で止める。履歴は `log_department_change` / `log_worker_department_change`
- 画面: 設定タブに「組織」（`src/components/tabs/settings/OrganizationSettings.jsx`）。部署の木・追加・編集・廃止・削除、所属の移動、所属のない社員、承認の流れの確認
- 作業員の編集画面に「所属部署」（廃止した部署は今の所属のときだけ出す）
- データアクセス `src/hooks/useOrganization.js`、純粋関数 `src/utils/organizationUtils.js`（木の並べ方・下の部署・部署のパス）

### 設計から変えた点・足した点

1. `resolve_approval_chain()` は段の数を制限せずに返す。有給の「下から 2 段」は有給の RPC 側で切る
2. 同じ人が続けて部署長の段は 1 回だけにする（§3 の規則に「前の段と同じ人」を明記した）
3. 部署の削除は、使われていなければできる（外部キーの RESTRICT で止まる）。使われている部署は廃止にする
4. `organization_change_logs` に `action`（insert / update / delete）を足した
5. `resolve_approval_chain()` を呼べるのは本人（`current_employee_id()`）と事務・管理者だけにした（作業員がほかの社員の所属と承認者を調べられないように）。ログインのない接続（DB の中の処理）は通す
6. 親の付け替えは advisory lock で 1 つずつにし、同時の付け替えで循環しないようにした。親の確認は、部署を作るときと親を変えたときだけ行う
7. 作業員の編集画面は、開いたときに所属部署を DB から読み直し、選び直したときだけ保存で送る（「組織」で移した所属を古い値で戻さない）

### まだやっていないこと

- 本番への適用と型の再生成。**マイグレーションを先に当ててから画面を出す**（作業員の保存が `department_id` を送るため）
- 本番で部署・部署長・所属を入れる（管理者・事務）
- 履歴（`organization_change_logs`）を画面で見る場所。今は DB にだけ残る
