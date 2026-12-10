# 承認の LINE WORKS 通知 設計書

- 作成日: 2026-12-02
- 状態: §1.1・§1.2 は 2026-12-02 にユーザーが決定済み（§1.2 はすべて推奨案）。実装済み（2026-12-02。
  `supabase/migrations/20261202010000_lineworks_approval_notifications.sql`。実装で変えた点は §7）。
  本番: 2026-12-07 に会社の LINE WORKS のアプリ・Bot と Secrets を設定し、`lineworks-notify` を再デプロイ（手動送信が届くことを確認）、
  マイグレーションを適用し `lineworks-dispatch` をデプロイ済み（§5 の 1〜3）。適用時、本番に入っていたが履歴に無かった
  `20261202000000` を `migration repair` で適用済みに記録した。作業員・担当者の ID と URL の入力（§5 の 4）と、承認からの通知の確認も 2026-12-07 にユーザーが本番で済ませた
  （残業・作業手当の承認待ちと承認済み、見積の承認依頼と承認・差し戻しの 4 種類が届いた）。
  `src/types/supabase.ts` は本番のスキーマから 2026-12-07 に生成し直した（§7-6）。
  画面の変更（設定タブ）は PR #14 のマージで公開済み
- きっかけ: 残業・見積の通知はアプリ内（作業員画面のお知らせ・承認待ち一覧、管理者画面の見積バッジ）でしか出ない。アプリを開いていないときにも知らせたい
- 根拠: リポジトリのマイグレーション（2026-12-02 時点の最新 `20261202000000_site_manager_overtime_approval.sql`）、画面のコード、`docs/HANDOFF_lineworks_integration.md`
- 関連: `docs/HANDOFF_lineworks_integration.md`（今ある LINE WORKS Bot の仕組み）、`docs/specs/site-manager-overtime-approval.md`（残業の承認の振り分け）

---

## 1. 目的と決めたこと

承認に関わる出来事が起きたら、今ある LINE WORKS Bot（`lineworks-notify` と同じ認証情報）から、関係する人へ個人宛てのメッセージを送る。
アプリ内の表示（お知らせ・承認待ち一覧・見積バッジ）はそのまま残し、LINE WORKS は「アプリを開いてもらうきっかけ」として足す。

### 1.1 ユーザーと決めたこと（2026-12-02）

| # | 論点 | 決定 |
|---|---|---|
| D1 | 方式 | 今ある Bot（Bot API・個人宛て）を使う。Incoming Webhook アプリ（トークルーム宛て）は使わない |
| D2 | 通知する出来事 | 次の 4 つすべて（§3） ①残業・作業手当の承認待ち → 承認する人 ②残業・作業手当の承認済み → 申請した作業員 ③見積の承認依頼 → 承認者 ④見積の承認・差し戻し → 依頼した担当者 |
| D3 | 送るタイミング | 出来事が起きるたびに、その都度すぐ送る（1 日 1 回のまとめ送信はしない） |

### 1.2 ユーザーと決めたこと（2026-12-02、すべて推奨案で決定）

| # | 論点 | 推奨案 | 理由 |
|---|---|---|---|
| Q1 | 事務・管理者（`office_staff`）の LINE WORKS ID | `office_staff` に `lineworks_user_id` を足し、設定画面で入力する。作業員と紐づいている担当者（`Workers.auth_user_id` が同じ）は、担当者側が空なら作業員側の ID を使う | 見積の承認者・依頼者は `office_staff` で、今は ID を持つ場所がない |
| Q2 | 通知を作る場所 | DB のトリガーで作る（画面からは送らない） | 残業・作業手当の申請は DB 関数 `save_daily_report` の中で作られる。作業員の下書きが電波の悪いところで後から送られることもあり、画面から送ると漏れる |
| Q3 | 承認後に時間・対象作業が変わって承認待ちに戻ったとき | もう一度、承認する人に送る | アプリ内でも承認待ち一覧に戻る。知らせないと承認が漏れる |
| Q4 | 承認待ちのまま申請を直したとき | 送らない（承認待ちになった最初の 1 回だけ） | 日報を直すたびに職長へ届くのを防ぐ |
| Q5 | 自分の申請を自分で承認できる人（職長・現場管理者 1 番目）の申請 | 承認待ちも承認済みも送らない | 承認者が本人。アプリ内のお知らせも自己承認では出ない（`approve_*` で確認済みになる） |
| Q6 | 承認する人がいない現場（職長も現場管理者も未設定） | 送らない（事務へ代わりに送ることはしない） | 今のアプリ内表示と同じ。事務は管理者画面で全件見られる |
| Q7 | 宛先の LINE WORKS ID が空のとき | 送らずに「宛先なし」として記録する | アプリ内の表示は今までどおり出る |
| Q8 | 通知の種類ごとの ON/OFF | 設定画面で 4 種類それぞれ ON/OFF できるようにする（全体の ON/OFF `lineworks_enabled` も今までどおり効く） | 試験導入なので、見積だけ先に試す、などをできるようにする |
| Q9 | 本文にアプリの URL を入れるか | 入れる。作業員宛ては作業員画面（`/worker.html`）、担当者宛ては管理者画面の見積を直接開く URL（`/?tab=estimate`。担当者宛ては見積の通知だけのため）。URL は `system_settings` に保存し、設定画面で入力する | 通知から 1 回で開けるようにする |
| Q10 | 送れなかったとき | 5 分おきに最大 3 回まで送り直す。それでも送れなければ「失敗」として残し、設定画面に直近の失敗を出す | LINE WORKS 側の一時的な不調で通知が消えないようにする |

---

## 2. 今の仕組み（2026-12-02 時点）

### 2.1 LINE WORKS Bot

- Edge Function `lineworks-notify`（`supabase/functions/lineworks-notify/`）。Service Account + JWT でトークンを取り、
  `POST /bots/{botId}/users/{userId}/messages` で個人宛てに送る（`lineworks.ts` の `getAccessToken` / `sendTextMessage`）
- 呼べるのは管理者（`admin` / `system_admin`）だけ。宛先は `Workers.lineworks_user_id` があり、退職していない作業員
- 使っている画面は、システム設定 → LINE WORKS タブの「手動送信」だけ
- **本番の状態（2026-12-02 に `supabase secrets list` で確認）**: 関数はデプロイ済み（2026-10-26）。
  ただし LINE WORKS の認証情報（`LINEWORKS_*` の Secrets）が登録されていないため、実際には送れない。
  `docs/HANDOFF_lineworks_integration.md` §4 の残作業（LINE WORKS 側のアプリ・Bot 作成と Secrets 登録）が終わっていない

### 2.2 アプリ内の通知

| 出来事 | 今の表示 | データ |
|---|---|---|
| 残業の承認待ち | 作業員画面。職長: 担当現場の承認待ち一覧。現場管理者 1 番目: 管理者の承認待ち一覧 | `OvertimeApprovals.status = 'pending'` |
| 作業手当の承認待ち | 作業員画面。職長: 担当現場の承認待ち一覧 | `WorkAllowanceApprovals.status = 'pending'` |
| 残業・作業手当の承認済み | 作業員画面のお知らせ（本人が確認するまで出る） | `status = 'approved'` かつ `acknowledged_at IS NULL`（`src/lib/approvalNotices.js`） |
| 見積の承認依頼 | 管理者画面の見積バッジ（承認者） | `estimates.status = 'pending'` かつ `approver_staff_id` = 自分 |
| 見積の承認・差し戻し | 管理者画面（依頼者が見積一覧で見る） | `estimates.status` が `approved` / `returned`、依頼者は `estimates.staff_id` |

### 2.3 承認する人の決まり方（残業）

`docs/specs/site-manager-overtime-approval.md` §1.2 のとおり。

- 申請者が現場管理者（`is_site_manager_member(project_id, worker_name)` が真）→ 現場管理者 1 番目（`Projects.site_manager_1_worker_id`）
- それ以外 → 担当職長（`Projects.foreman_worker_id`）
- 作業手当は、申請者に関係なく担当職長

---

## 3. 送る通知

| 種類（`kind`） | きっかけ | 宛先 | 本文の例 |
|---|---|---|---|
| `overtime_pending` | `OvertimeApprovals` が承認待ちになった（作られた、または承認済みから戻った） | §2.3 の承認する人（作業員） | 【残業の承認待ち】〇〇現場 12/2 山田太郎 時間外 2.0 時間（うち早出 1.0 時間）。作業員画面から承認してください。（URL） |
| `allowance_pending` | `WorkAllowanceApprovals` が承認待ちになった | 担当職長 | 【作業手当の承認待ち】〇〇現場 12/2 山田太郎（ケレン）。… |
| `overtime_approved` / `allowance_approved` | 承認済みになった（承認した人が本人でないとき） | 申請した作業員（`worker_name` が一致する、退職していない作業員） | 【残業が承認されました】〇〇現場 12/2 2.0 時間（承認: 佐藤）。 |
| `estimate_pending` | `estimates.status` が `pending` になった | 承認者（`approver_staff_id`） | 【見積の承認依頼】〇〇様 〇〇工事 見積 No.123（依頼: 鈴木）。管理者画面から確認してください。（URL） |
| `estimate_approved` / `estimate_returned` | `approved` / `returned` になった | 依頼者（`staff_id`）。承認者と同じ人なら送らない | 【見積が差し戻されました】〇〇工事 見積 No.123。理由: … |

- 本文は 1000 文字以内（LINE WORKS のテキスト上限）。長い項目（理由など）は切り詰める
- 金額は本文に入れない（LINE WORKS のトークに残るため。見積は件名・番号・依頼者だけ）

---

## 4. 仕組み

```
[DB] OvertimeApprovals / WorkAllowanceApprovals / estimates
   │  AFTER INSERT/UPDATE トリガー（§4.2 の条件のときだけ）
   ↓
[DB] notification_outbox に 1 行追加（宛先・本文を確定して保存）
   │  AFTER INSERT（文単位）トリガー → pg_net で Edge Function を呼ぶ
   │  ＋ pg_cron で 5 分おきに呼ぶ（送り直し用）
   ↓
[Edge Function] lineworks-dispatch
   │  未送信の行を取り出して送る → 結果（sent / failed / no_recipient）を書き戻す
   ↓
[LINE WORKS] 個人宛てメッセージ
```

### 4.1 テーブル `notification_outbox`（新規）

| 列 | 型 | 内容 |
|---|---|---|
| `id` | bigint identity | |
| `kind` | text | §3 の種類 |
| `source_table` / `source_id` | text / bigint | きっかけになった行 |
| `recipient_type` | text | `worker` / `staff` |
| `recipient_id` | bigint | `Workers.id` または `office_staff.id` |
| `message` | text | 送る本文（トリガーで確定） |
| `status` | text | `pending` / `sending` / `sent` / `failed` / `no_recipient` / `disabled` |
| `attempts` | int | 送った回数 |
| `last_error` | text | |
| `created_at` / `sent_at` | timestamptz | |

- RLS: 読めるのは事務・管理者（設定画面の失敗表示用）。書くのはトリガー（SECURITY DEFINER）と Edge Function（service role）だけ
- 古い行は 90 日で消す（pg_cron）

### 4.2 トリガーの条件

- 承認待ちになった: `INSERT` で `status = 'pending'`、または `UPDATE` で `OLD.status <> 'pending' AND NEW.status = 'pending'`
- 承認済みになった: `UPDATE` で `OLD.status <> 'approved' AND NEW.status = 'approved'`
- 見積: `NEW.status IS DISTINCT FROM OLD.status` で、新しい状態が `pending` / `approved` / `returned`
- 種類ごとの設定が OFF なら、outbox に入れない
- トリガーが失敗しても元の保存（日報・承認・見積）は止めない（`EXCEPTION WHEN OTHERS` で握りつぶし、`RAISE WARNING` だけ出す）

### 4.3 Edge Function `lineworks-dispatch`（新規）

- ユーザーのログインでは呼ばない。DB（pg_net）から呼ぶ（`verify_jwt = false`）。
  DB が付けるヘッダ `x-dispatch-token` を表 `lineworks_dispatch_token` の値と比べる。リクエストの本文は使わず、outbox に積まれた行を送るだけ（§7-1）
- `status = 'pending'`（と、送り直し対象の `failed` で `attempts < 3`）の行を `FOR UPDATE SKIP LOCKED` で取り、`sending` にしてから送る（重複送信を防ぐ）
- 宛先の LINE WORKS ID はここで引く（Q1: 担当者は `office_staff.lineworks_user_id` → 空なら紐づく作業員の ID）
- `lineworks_enabled` が OFF なら `disabled` にして送らない
- JWT・トークン・送信は `lineworks-notify/lineworks.ts` を共通化して使う（`supabase/functions/_shared/lineworks.ts` に移す）

### 4.4 設定画面（システム設定 → LINE WORKS タブ）

- 「承認の通知」カードを足す: 種類ごとの ON/OFF（Q8）、作業員画面・管理者画面の URL（Q9）、直近の送信失敗の一覧（Q10）
- 「担当者の LINE WORKS ID」カードを足す（Q1）。作業員の ID 一覧と同じ形

---

## 5. 本番で使えるようになるまで

1. （ユーザー作業）`docs/HANDOFF_lineworks_integration.md` §5 のとおり、LINE WORKS 側でアプリ・Bot を作り、`LINEWORKS_*` の Secrets を登録する
2. `lineworks-notify` をデプロイし直す（共通処理を `_shared/` に移し、秘密鍵の読み込みの不具合を直したため。§7-4）。
   設定画面の手動送信で、テスト送信が届くことを確かめる
3. この設計の DB マイグレーションを適用し（pg_net・pg_cron を有効にする）、`lineworks-dispatch` をデプロイする
4. 設定画面で作業員・担当者の LINE WORKS ID と URL を入れ、種類ごとの ON/OFF を確かめる

「LINE WORKS 通知を有効にする」が OFF の間は、トリガーは outbox に何も積まない（§7-2）。アプリの動きは今と変わらない。
1 より前に 3 をして ON にすると、通知は送れずに「失敗」になる（3 回送り直したあと止まる）。

---

## 6. 変更するファイル（予定）

| ファイル | 内容 |
|---|---|
| `supabase/migrations/2026120301xxxx_lineworks_approval_notifications.sql` | `notification_outbox`、`office_staff.lineworks_user_id`、`system_settings` の設定列、トリガー、pg_net / pg_cron |
| `supabase/functions/_shared/lineworks.ts` | `lineworks-notify/lineworks.ts` を移す |
| `supabase/functions/lineworks-dispatch/` | 新規 |
| `src/features/lineworks/lineworksNotify.js` | 担当者 ID・設定・送信失敗の取得と保存 |
| `src/components/tabs/settings/LineWorksSettings.jsx` | §4.4 のカード |
| `docs/HANDOFF_lineworks_integration.md` | スコープ外の記述（自動通知）を更新 |

---

## 7. 実装で変えた点・足した点（2026-12-02）

1. **Edge Function の呼び出しの確かめ方を変えた**（§4.3 を変更）。合言葉は Secrets・Vault に手で入れず、マイグレーションが
   表 `lineworks_dispatch_token`（画面からは読めない）に作る。DB はこの値をヘッダ `x-dispatch-token` に付けて呼び、
   `lineworks-dispatch` は service role で同じ表を読んで比べ、合わなければ outbox に触らずに 401 を返す。
   リクエストの本文は使わない（積まれた行を送るだけ）。
   呼び出し先の URL は DB 関数 `_lineworks_dispatch_url()` に固定で書いた（管理者が書き換えられる `system_settings` には置かない）
2. **全体の ON/OFF が OFF のときは outbox に積まない**（§4.2 に追加）。設定前に「`disabled`」の行がたまらないようにした。
   送る直前にも確かめ、その間に OFF になった行は `disabled` にする
3. **1 つのトランザクションで何行積んでも、Edge Function を呼ぶのは 1 回**。日報の保存で複数の申請ができても、
   コミット後にまとめて取り出し、宛先ごとに 1 通にまとめて送る（1000 文字を超えたら分ける）
4. **既存の不具合の修正**: `lineworks.ts` の秘密鍵の読み込みで、Secrets に入れたとき改行が「`\n`」の 2 文字に化けた鍵を
   直す処理が、正規表現の書き方の誤り（`/\n/` → 本物の改行に当たる）で何もしていなかった。`/\\n/` に直し、テストを足した
   （`supabase/functions/_shared/lineworks.test.ts`）。共通処理は `supabase/functions/_shared/lineworks.ts` に移した
5. 1 人宛ての通知を複数通に分けたときは、1 通送るごとにその通の行を送信済みにする。途中の通で失敗したら、
   送れていない行だけを失敗にする（送り直しで届いた通を重ねて送らない）。送信済みの書き戻しに失敗したときは、
   ほかの宛先への送信を続け、ログに残す（その行は 10 分後に送り直され、重複して届く）
6. `src/types/supabase.ts`（自動生成）は、マイグレーションを本番に適用したあと 2026-12-07 に
   `npx supabase gen types typescript --linked` で生成し直した（`notification_outbox`・`lineworks_dispatch_token`・
   `office_staff.lineworks_user_id`・`system_settings` の通知設定列・関連する DB 関数が入った）
7. **残業の本文は「時間外 X 時間（うち早出 Y 時間）」**。`requested_hours` は条件外の早出を含む合計で、
   早出の内訳 `requested_early_hours` は日報の保存で申請を作った「あと」に別の UPDATE で入る。
   承認待ちの通知では早出を `_unapproved_early_total()` で日報から数え直し、承認済みの通知では行の値を使う
8. 設定画面は、担当者の ID（このマイグレーションで足した列）が読めなくても、作業員の ID と手動送信は使えるようにした
   （画面が先に本番に出ても壊れない）

### 7.1 検証

| 検証 | 結果 |
|---|---|
| DB: `python scripts/test-lineworks-notifications-db.py --port <別クラスタ>`（pg_net・pg_cron は呼び出しを記録するだけの代わりを使う） | 2026-12-02 に 17 件すべて通過 |
| Edge Function の送信処理: `npx vitest run supabase/functions/lineworks-dispatch supabase/functions/_shared` | 16 件すべて通過 |
| `npx vitest run --exclude 'scratch/**'` / `npx vite build` | 745 件通過 / 成功 |
| LINE WORKS への実送信（テスト用の LINE WORKS）: `node --experimental-strip-types scripts/lineworks-send-test.mjs`。本番と同じ `_shared/lineworks.ts` と `composeChunks` で、通知の見本 3 件を 1 通にまとめて送る | 2026-12-03 に成功。テストアカウントに届き、改行・URL のリンクも正しく出た（§7.2） |
| 承認から LINE WORKS までの通し（トリガー → pg_net → `lineworks-dispatch`）、本番の pg_net・pg_cron | 2026-12-07 にユーザーが本番で確認。作業員・担当者の ID と URL を入れ、残業・作業手当の承認待ち／承認済み、見積の承認依頼／承認・差し戻しの 4 種類が LINE WORKS に届いた |

### 7.2 テスト用の LINE WORKS で分かったこと（2026-12-03）

- 送信テストは本番の Supabase に触れない。設定はプロジェクト直下の `.env.lineworks.local`（`.gitignore` の `.env.*` でコミットされない）に、
  Client ID・Client Secret・Service Account・Bot ID・秘密鍵ファイルの場所・送り先を書く。`--dry-run` を付けると本文を表示するだけで送らない
- 送り先の ID は、その LINE WORKS での**アカウントの ID**。テスト用に作った LINE WORKS では `名前@works-数字` の形で、
  会社のメールアドレスでは送れない（`INVALID_PARAMETER: userId (…) does not exist.` が返る）。
  本番の `Workers.lineworks_user_id` / `office_staff.lineworks_user_id` にも、本番の LINE WORKS でのアカウントの ID を入れる
- 管理者画面で Bot を追加したあと、**使用権限に送り先の人を入れないと届かない**（追加した直後は「0 人」）
- Bot との 1:1 トークは入力欄が「テキストは入力できません」になり、通知専用として使える

---

## 8. 資格の期限の通知（月 1 回。2026-12-10 追加、ロードマップ P1-9）

承認の通知と同じ outbox・`lineworks-dispatch` に乗せる。マイグレーション `20261210090000_cert_expiry_lineworks_digest.sql`（未適用）。

| 項目 | 内容 |
|---|---|
| 種類（`kind`） | `cert_expiry`（`notification_outbox` の CHECK に追加） |
| 送る日時 | 毎月 1 日 9:00（日本時間）。pg_cron `cert-expiry-digest`（`0 0 1 * *` UTC）が `_enqueue_cert_expiry_digest()` を呼ぶ |
| 対象の資格 | 有効期限が日本時間の今日より前（期限切れ）、または今日から 60 日後まで。退職済み（退職日が今日以前）・協力業者の作業員・名前が空の作業員・期限が空や読めない資格は除く。画面のバッジ（`src/utils/certificationExpiry.js`）と同じ決まり |
| 宛先 | `office_staff.role` が `admin` / `office` の担当者のうち、LINE WORKS ID が分かる人（担当者の ID、空なら同じログインの在籍中の作業員の ID）。ID の無い人は積まない（毎月「宛先なし」が並ばないように。Q7 と違う扱い）。システム管理者には送らない |
| 本文 | 件数の見出しと、期限の早い順の一覧（作業員名・資格名・期限・残り日数）。800 文字に収まらない分は「ほか N 件」。該当が無い月は送らない |
| 重複 | 同じ月に何度呼ばれても、同じ宛先には 1 回（`source_table = 'WorkerCertifications'`、`source_id` = 年月 `YYYYMM`） |
| ON/OFF | `system_settings.lineworks_notify_cert_expiry`（既定 ON、設定画面の「承認の通知」カードに追加）。全体の `lineworks_enabled` も効く |
| URL | 管理者画面の URL（`lineworks_admin_app_url`）の `tab` を `settings` に替え `sub=certs` を足したもの（`lineworks-dispatch` の `certExpiryUrl`）。同じ担当者宛ての見積の通知とは別の通にする |

検証: `python scripts/test-cert-expiry-digest-db.py --port 55432`（13 件）、`npx vitest run supabase/functions/lineworks-dispatch src/utils/certificationExpiry.test.js`。
