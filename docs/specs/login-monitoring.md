# 不正アクセスの検知（ログイン監視） 設計書

- 作成日: 2026-12-21（/grill-me で決定）
- 状態: 設計のみ。未実装
- 関連: [`security-permissions.md`](security-permissions.md)（ロール・RLS）、[`login-id.md`](login-id.md)（独自ログインID・`manage-staff-login`）、
  [`worker-login.md`](worker-login.md)（作業員の個人ログイン・退職時の BAN）、
  [`lineworks-approval-notifications.md`](lineworks-approval-notifications.md)（`notification_outbox` と `lineworks-dispatch`）

## 1. 目的と背景

ログインは独自ID → 架空メール（`@login.invalid`）に変換して Supabase Auth を使っている。そのため Supabase が標準で
送る「新しいログインがありました」系のメールは誰にも届かず、**アカウントが乗っ取られても気付く手段が無い**。
自前のログイン履歴・失敗回数の記録も無い。

これを、少人数の会社の業務アプリに見合う手間で埋める。

## 2. 決定事項

| # | 論点 | 決定 |
|---|------|------|
| 1 | 対象 | A: パスワードの総当たり・乗っ取り / B: 正規アカウントの悪用。工程表の共有URLの漏えい（C）・RLS をすり抜ける直接アクセス（D）は対象外 |
| 2 | 検知の方針 | **「ログインの成功」の怪しさを見る**。失敗の検知はしない。総当たりの抑止は Supabase 標準のレート制限に任せる |
| 3 | 通知するルール | ① system_admin / admin / office が**初めての端末**からログイン ③ 全員の**国外 IP** からのログイン。② 深夜帯は記録だけ。④ 離れた IP からの連続ログインは見送り |
| 4 | ログインの拾い方 | `pg_cron` で 5 分おきに `auth.sessions` の新しい行を読み、`login_events` に写す。ログインの処理には割り込まない |
| 5 | 通知先 | **本人＋システム管理者**（現在 1 人）。LINE WORKS（`notification_outbox` 経由）とアプリ内の表示 |
| 6 | 「同じ端末」の判定 | User-Agent から **OS ＋ ブラウザの種類**だけを取り出す（バージョン・IP は無視）。導入から **14 日間は学習期間**（記録のみで通知しない） |
| 7 | 国の判定 | DB-IP Lite（CC BY 4.0）から**日本の範囲だけ**を DB のテーブルに入れ、SQL で判定。外部 API は使わない。更新は数か月に 1 回、スクリプトを手で実行 |
| 8 | B の範囲 | **60 日間ログインしていない**アカウントの一覧を、月初にシステム管理者へ送る。権限の濫用の検知は見送り（§8） |
| 9 | 検知後の対処 | 管理者画面に「ログイン履歴」と「全端末からログアウトさせる」を足す（`manage-staff-login` を拡張）。そのあと既存のパスワードリセットを使う。**自動でセッションを切ることはしない** |
| 10 | 見られる人と保存期間 | `assert_can_manage_staff_login` と同じ線引き（admin は office / worker / viewer の分、system_admin は全員分）＋**本人は自分の分**。書き込みは `pg_cron` の処理だけ。保存は **1 年** |
| 11 | 監視が止まったとき | 処理が最後に成功した時刻を記録し、**30 分以上空いたら** system_admin の管理者画面に警告を出す |

### 検討して採用しなかった案

- **ログイン失敗の検知**: 失敗は DB（`auth.audit_log_entries`）に残らず、Auth ログは Free プランでは約 1 日しか残らない。
  失敗を受け取る Password Verification Hook は上位プランのみ。画面側で失敗を記録しても、anon key で
  `/auth/v1/token` を直接叩かれるとすり抜けられる。確実に取るには Pro 以上への移行が要る。
- **`auth.sessions` へのトリガー**（即時に拾える）: Supabase 管理下の表への割り込みで、Auth のアップデートで壊れうる。
  トリガーのエラーが**ログインそのものの失敗**になる。
- **Custom Access Token Hook**: トークンの更新（約 1 時間ごと）でも呼ばれ、ログインとの区別が要る。フックの失敗がログインの失敗に直結する。
- **全員に「初めての IP」を通知**: 作業員はキャリア回線で IP が頻繁に変わり、誤報だらけになる。
- **深夜ログインの通知**: 早出・残業で日常的に起きるので、通知すると狼少年になる。
- **外部の Geo-IP API**（ipinfo.io など）: 従業員の IP を外部に送ることになり、規約・停止時の扱いも要る。
- **検知時にセッションを自動で切る**: ①は機種変更などの誤報がありうるので、現場の日報入力を止めてしまう。

## 3. 前提として確かめたこと（2026-12-21、本番 DB を読み取りのみ）

| 対象 | 結果 |
|------|------|
| `auth.audit_log_entries` | `login` は記録される（直近 30 日で 171 件）が、**`ip_address` は空** |
| `auth.sessions` | ログインごとに 1 行でき、**`ip` と `user_agent` が入っている**。ログアウト・期限切れで行が消える |
| 拡張機能 | `pg_cron` と `pg_net` は有効 |
| プラン | Free（`security-permissions.md` §9.1） |

## 4. データ

### 4.1 `login_events`（ログイン履歴）

| 列 | 型 | 内容 |
|----|----|------|
| `id` | bigint identity PK | |
| `session_id` | uuid UNIQUE | `auth.sessions.id`。二重に取り込まないためのキー |
| `auth_user_id` | uuid | ログインしたユーザー（Auth ユーザー削除後も残すため FK は張らない） |
| `staff_id` | bigint NULL | 取り込み時点の `office_staff.id` |
| `role` | text NULL | 取り込み時点のロール（後でロールが変わっても当時の判定が分かるように） |
| `display_name` | text NULL | 取り込み時点の名前（削除後も残すため。`login-id.md` の `operator_staff_name` と同じ考え方） |
| `logged_in_at` | timestamptz | `auth.sessions.created_at` |
| `ip` | inet NULL | |
| `user_agent` | text NULL | 生の値 |
| `device_key` | text | `iOS / Safari` のような正規化した値（§5.1）。判定できないときは `unknown` |
| `is_domestic` | boolean NULL | 日本の範囲に入るか。IP が無ければ NULL |
| `is_night` | boolean | 22 時〜5 時（日本時間）か。記録のみ |
| `alerts` | text[] | 該当したルール（`new_device` / `foreign_ip`）。空なら通知なし |
| `notified` | boolean | 通知を積んだか（学習期間中は false） |
| `created_at` | timestamptz | 取り込んだ時刻 |

- RLS: SELECT のみ許可（§6）。INSERT / UPDATE / DELETE のポリシーは作らない（書くのは SECURITY DEFINER の関数だけ）。
- 1 年より古い行は月 1 回の `pg_cron` で削除する。

### 4.2 `known_devices`（覚えている端末）

| 列 | 型 | 内容 |
|----|----|------|
| `auth_user_id` | uuid | |
| `device_key` | text | |
| `first_seen_at` / `last_seen_at` | timestamptz | |

- 主キーは `(auth_user_id, device_key)`。①の判定はこの表に行が無いかどうか。
- 画面からは見せない（`login_events` から分かる）。RLS 有効・ポリシー無し。

### 4.3 `jp_ip_ranges`（日本の IP 範囲）

| 列 | 型 | 内容 |
|----|----|------|
| `range` | cidr | IPv4・IPv6 の両方 |

- GiST インデックス（`inet_ops`）を張り、`ip <<= ANY` ではなく `EXISTS (... WHERE range >>= ip)` で引く。
- DB-IP Lite は「開始〜終了」の形式なので、取り込みスクリプトで CIDR に分割する。
- **表示義務**: CC BY 4.0 のため、ログイン履歴の画面に「IP Geolocation by DB-IP」のクレジットとリンクを出す。
- RLS 有効・ポリシー無し（判定関数からだけ使う）。

### 4.4 `login_monitor_state`（監視の状態、1 行固定）

| 列 | 内容 |
|----|------|
| `id` | 1 固定（`system_settings` と同じ方式） |
| `last_scanned_session_at` | どこまで取り込んだか（`auth.sessions.created_at` の最大値） |
| `last_success_at` | 処理が最後に成功した時刻（§7.3 の警告に使う） |
| `learning_until` | 学習期間の終わり（導入時に「適用日＋14 日」を入れる） |
| `ip_ranges_updated_at` | `jp_ip_ranges` を最後に更新した日 |

- 読めるのは system_admin だけ。

### 4.5 `notification_outbox` の変更

- `kind` の CHECK に `login_alert`（怪しいログイン）と `dormant_accounts`（休眠アカウントの一覧）を足す。
- `source_table = 'login_events'`、`source_id = login_events.id`。休眠一覧は `source_table = 'login_monitor_state'`、`source_id` は 1。
- 宛先は既存の `recipient_type`（`staff` / `worker`）と `recipient_id` をそのまま使う。作業員は `Workers.lineworks_user_id`、
  担当者は `office_staff.lineworks_user_id` で届く。

## 5. 判定

### 5.1 `device_key` の作り方

User-Agent から OS とブラウザの種類だけを取り出し、`<OS> / <ブラウザ>` にする。正規化の規則は SQL の関数 1 つにまとめる。

| OS | 判定の例 |
|----|----------|
| `iOS` | `iPhone` / `iPad` |
| `Android` | `Android` |
| `Windows` / `macOS` / `Linux` | それぞれの文字列 |

| ブラウザ | 判定の例（上から順に見る） |
|----------|-----------------------------|
| `Edge` | `Edg/` |
| `Chrome` | `Chrome/` / `CriOS/` |
| `Firefox` | `Firefox/` / `FxiOS/` |
| `Safari` | `Safari/`（上のどれにも当たらないとき） |
| `PWA` | 実装時に、ホーム画面に追加した PWA の User-Agent を実機で確かめて決める |

- iPadOS の Safari は User-Agent が Mac と同じになる。その場合は `macOS / Safari` として扱い、そのまま「別の端末」として覚える
  （誤報は最初の 1 回だけで済む）。
- 判定できなければ `unknown`。`unknown` は①の対象にしない（誤報を避ける）が、記録には残す。

### 5.2 ルール

| ルール | 条件 | 対象 |
|--------|------|------|
| ① `new_device` | `known_devices` に `(auth_user_id, device_key)` が無い、かつ `device_key <> 'unknown'` | 取り込み時点のロールが `system_admin` / `admin` / `office` |
| ③ `foreign_ip` | `ip` があり、`jp_ip_ranges` のどの範囲にも入らない | 全員 |

- 学習期間中（`now() < learning_until`）は `alerts` を記録するが、通知は積まない（`notified = false`）。`known_devices` は学習期間中も覚える。
- ①に当たったログインでも、端末は `known_devices` に**覚える**（同じ端末で 2 回目以降は鳴らない）。乗っ取りだった場合は §7.2 の対処で
  その端末の行も消す。
- `ip` が NULL のときは③を判定しない（`is_domestic = NULL`）。

## 6. 権限（RLS）

| 対象 | 見られる人 |
|------|------------|
| `login_events` | 本人（`auth_user_id = auth.uid()`）／ admin は office・worker・viewer の行／ system_admin は全員の行 |
| 「全端末からログアウト」 | `assert_can_manage_staff_login` と同じ（admin は office・worker・viewer、admin / system_admin は system_admin だけ）。本人は対象外（自分の操作は既存のログアウトで足りる） |
| `login_monitor_state` | system_admin だけ |
| `known_devices` / `jp_ip_ranges` | 誰も直接は読めない |

- `login_events` の admin 用の判定は、行の `role`（取り込み時点）ではなく**今のロール**で行う（昇格した人の過去の履歴を admin に見せないため）。
  ロールの引き方は `assert_can_manage_staff_login` の中身に合わせる。

## 7. 処理

### 7.1 5 分おきの取り込み（`pg_cron`）

SECURITY DEFINER の関数 `scan_login_sessions()` を 5 分おきに呼ぶ。1 回の処理で次を行う。

1. `auth.sessions` から `created_at > last_scanned_session_at` の行を読む（`session_id` の UNIQUE で二重取り込みを防ぐ）。
2. 1 行ずつ `device_key`・`is_domestic`・`is_night`・`alerts` を出し、`login_events` に入れる。`known_devices` を更新する。
3. 学習期間でなく `alerts` が空でなければ、`notification_outbox` に `login_alert` を積む（§7.4）。
4. `last_scanned_session_at` と `last_success_at` を更新する。

- **見落としの穴**: 5 分以内にログアウトされたセッションは行が消え、取り込めない。今回は塞がない。必要になったら、
  `auth.audit_log_entries` の `login` の件数と突き合わせ「IP の分からないログインがあった」ことだけ拾う処理を足す。
- 例外は関数の中で捕まえず、`pg_cron` の失敗として残す（`last_success_at` が進まないので §7.3 で気付ける）。

### 7.2 検知後の対処（管理者画面）

- 担当者・作業員のログイン管理の画面に「ログイン履歴」を足す（日時・端末・IP・国内／国外・深夜・通知したか）。
- 同じ画面に「全端末からログアウトさせる」ボタンを足す。Edge Function `manage-staff-login` に操作を 1 つ追加し、
  権限の確認は `assert_can_manage_staff_login` を使う。Auth の管理 API でそのユーザーの全セッションを消し、
  `known_devices` のそのユーザーの行も消す（乗っ取りに使われた端末を「覚えた端末」から外す）。
- 確認は `useConfirm()` の `confirm()` で出す。操作は `login-id.md` の管理操作と同じく履歴に残す。
- 対処の流れ（運用）: 本人から「心当たりがない」と連絡 → 管理者が履歴を確かめる → 全端末からログアウト → 既存のパスワードリセットで新しいパスワードを渡す。

### 7.3 監視が止まったときの警告

- system_admin が管理者画面を開いたとき、`last_success_at` が 30 分より前なら、画面の上部に
  「ログイン監視が止まっています（最終確認 ○時○分）」を出す。
- 同じ帯で、`jp_ip_ranges` の更新から 6 か月を超えていれば「IP の国判定の表が古くなっています」も出す。

### 7.4 通知

**怪しいログイン（`login_alert`）**

- 宛先は本人とシステム管理者。本人がシステム管理者なら 1 通にまとめる。
- 文面の例:
  > ○○さんのアカウントに、初めての端末（iOS / Safari、IP 203.0.113.5）から 12/21 14:05 にログインがありました。
  > 心当たりがなければ、すぐに管理者に連絡してください。

  国外 IP のときは「国外の可能性がある IP（…）から」とする（`jp_ip_ranges` が古いと誤判定がありうるため断定しない）。
- 宛先に LINE WORKS ID が無い・LINE WORKS がオフのときは、既存どおり `no_recipient` / `disabled` で残る。
- アプリ内の表示: system_admin の管理者画面に「未確認の怪しいログイン」の件数を出し、ログイン履歴から確認済みにできるようにする。
  本人向けのアプリ内表示（作業員画面のお知らせへの相乗りなど）の形は**実装時に決める**（§9）。

**休眠アカウント（`dormant_accounts`）**

- 月初に 1 回、`pg_cron` で `auth.users.last_sign_in_at` が 60 日より前（または NULL で作成から 60 日超）のログインを集め、
  システム管理者に 1 通で一覧を送る。BAN 済みのユーザーは除く。
- 一覧には操作のリンクは付けない。管理者が既存の画面で BAN・削除を判断する。

### 7.5 月 1 回の掃除

- `login_events` の 1 年より古い行を削除する。

## 8. 見送ったこと

- **権限の濫用の検知**（ふだん触らないデータの大量閲覧など）: Free プランでは DB の読み取りの記録が取れず、画面の操作を一つずつ記録する
  作り込みが要るわりに誤報が多い。
- **工程表の共有URLの漏えい（C）**: 漏れてもキーの作り直しで止められる。
- **RLS で弾かれたリクエストの記録（D）**: RLS は監査のフェーズ1（`HANDOFF_security_audit.md`）で検証済み。
- **ログイン失敗の検知**: §2「検討して採用しなかった案」。Pro プランに移行したら Password Verification Hook と漏洩パスワード保護を合わせて再検討する。

## 9. 実装時に決めること

- PWA（ホーム画面に追加）の User-Agent が通常のブラウザと同じかどうか（§5.1）。
- 本人向けのアプリ内表示の形（作業員画面のお知らせ・管理者画面の帯のどちらに出すか）。
- `jp_ip_ranges` の取り込みスクリプト（`scripts/` に置く。DB-IP Lite の CSV → 日本の行だけ → CIDR に分割 → 表を入れ替え → `ip_ranges_updated_at` を更新）。
- 本番への反映順: マイグレーション（表・関数・`pg_cron` の登録・`learning_until` の設定）→ `jp_ip_ranges` の取り込み → Edge Function → 画面。
  `jp_ip_ranges` が空のまま取り込みが動くと全員が③に当たるので、**表が空なら③を判定しない**ようにしておく。

## 10. テスト

- `device_key` の正規化: 代表的な User-Agent（iPhone Safari / Android Chrome / Windows Edge / Mac Safari / iPad / 不明）を DB テストで確かめる。
- ルール: 学習期間の内外、ロールごとの①の対象、③の国内／国外／IP なし／`jp_ip_ranges` が空、本人＝システム管理者のときに 1 通になること。
- RLS: 本人・admin・system_admin・worker で `login_events` の見える行が §6 のとおりか。anon は何も読めないこと。
- 「全端末からログアウト」: `handler.test.ts` に、権限の線引き（admin が admin を操作できないこと）と `known_devices` の削除を足す。
- 既存の DB テスト（`scripts/test-login-id-db.py` など）と同じく、ローカルのテスト用クラスタで流す。
