# 早出（遠方現場の移動・現場環境）の扱い 設計書

- 作成日: 2026-11-30
- 状態: 本番反映済み（マイグレーション `20261130000000_early_overtime_conditions.sql`。適用開始日は 2026-12-01。2026-12-08 に `RELEASES.md` で確認）
- 経緯: 事務から「早出は承認なしの残業扱いになっているが、実際は現場までの距離（20km 以上）と Google マップの移動時間で決まる」との指摘があった。あわせて、近い現場でも現場環境の制限で早朝から作業することがあるため、早出を条件で分けたい
- 新しい日報の様式: 出発時間の行を追加し、作業手当欄に早出を出さない（2026-11-30 に合意した PDF の見本による）
- 行番号は 2026-11-30 時点のもの

---

## 1. 決定事項

| # | 項目 | 決定 |
|---|---|---|
| 1 | 工事基本設定に持たせる項目 | 距離（km）・片道の移動時間（分）・作業開始可能時刻。それぞれ独立して入力でき、両方を入れることもできる |
| 2 | 「遠方」の判定 | 移動時間が入っている現場を遠方とする。距離が 20km 未満でも入力でき、そのときは注意を表示するだけ |
| 3 | 「現場環境」の判定 | 作業開始可能時刻が入っている現場を現場環境とする |
| 4 | 移動時間の求め方 | 事務が Google マップで調べ、手で入力する（API は使わない）。起点は会社（集合場所） |
| 5 | 出発の目安 | （作業開始可能時刻。未設定なら 08:00）− 移動時間 を 15 分単位に切り下げた時刻（2026-11-30 追加決定。作業員画面の時刻が 15 分刻みのため）。例: 移動 90 分・開始可能 06:00 → 04:30、移動 95 分 → 06:25 → 06:15 |
| 5-2 | 実際の出発時間 | 目安はあくまで目安なので、工事基本設定で現場ごとに実際の出発時間（会社出発）を決められる。初期値は目安（`Projects.actual_departure_time` は NULL）。入れた現場は、目安の代わりにこの時刻を承認の基準にする（2026-12-09 追加決定。例: 目安 06:45 の現場で実際の出発を 06:30 にすると、06:30 出発は承認不要） |
| 6 | 出発時間の入力 | 遠方の現場が現場①（その日の最初の現場）のときだけ欄を出す。原則は会社（集合場所）を出た時刻。自宅から直行した日は入れないが、例外として直行の日でも早出になる場合は、出発した時刻を入れる（計算は会社出発と同じ。2026-12-01 変更） |
| 7 | 出発時間欄の初期値 | 空欄。横に「目安 6:15（会社出発）」と表示し、「目安を入れる」ボタンで入力できる。目安より早い時刻には警告を出すが、保存は止めない |
| 8 | 現場環境の早出 | これまでどおり、時間欄の開始を 08:00 より前で入力する。出発時間欄は使わない |
| 9 | 労働時間・人工 | 出発時間があれば、労働時間は出発時刻から数える（休憩は今の計算どおり控除する）。見本の例: 出発 6:00、時間 08:00〜17:30 → 9.5h（1.3人工） |
| 10 | 承認不要の早出 | 条件内の早出。(a) 出発の目安以降に出発し、08:00 までに移動した分。(b) 作業開始可能時刻以降、08:00 までに作業した分 |
| 11 | 承認が要る時間外 | 条件外の早出と残業。条件外の早出とは、(a) 区分の無い現場で 08:00 より前に始めた分、(b) 出発の目安より早く出発した分、(c) 作業開始可能時刻より前に始めた分。どれも残業の承認申請（`OvertimeApprovals`）に合算する |
| 12 | 承認画面 | 「時間外 1.5H（うち早出 1.0H・残業 0.5H）」のように内訳を出す。理由は今と同じく任意 |
| 13 | 原価 | 出発から現場①での作業開始までの時間は、現場①の原価に「移動（早出）」として入れる。工種には割り振らない（工種の目標時間との比較には入れない） |
| 14 | 移動が 08:00 をまたぐ場合 | まれなので、入力する時刻の調整で対処する。計算は #9 のとおり出発時刻から数え、特別な表示はしない |
| 15 | 就労日報（PDF・Excel） | すぐに新しい様式へ切り替える。出発時間の行を追加し、作業手当欄には早出を出さず「残業 X.XH」だけを出す。この時間には承認が要る早出を含める。備考の時間・人工の表示はそのまま |
| 16 | 集計 Excel | 時間外を「時間外／うち移動（早出）／うち早出（承認不要）／うち承認対象」の 4 列にする。作業明細では、移動（早出）を作業項目「移動（早出）」の 1 行として出す |
| 17 | 適用開始日 | `system_settings` に持たせ、事務が変えられるようにする。新しい計算はこの日以降の日報だけに使い、それより前の日報は今の扱いのまま変えない。帳票の様式は #15 のとおり適用開始日を待たずに切り替え、適用開始日より前の分は出力した Excel を手で直す |
| 18 | 管理画面での修正 | 出発時間は管理画面からも入力・修正できる。承認が要る時間の再計算と承認申請の同期は、作業員画面からの保存と同じ DB の処理で行う |
| 19 | 現場の住所 | 工事基本設定に現場の住所を足し、「会社の住所 → 現場の住所」の経路を Google マップで開くリンクを付ける（URL を開くだけ。API は使わない） |
| 20 | 条件を後から変えたとき | 保存時に「計算し直しますか？」と確認し、「はい」なら DB で計算し直す。期間は事務が指定した日以降（初期値は工期の開始日。適用開始日より前は対象外）。承認待ちの申請は時間を直し、不要になったものは取り下げる。承認済みの申請は変えない |
| 21 | 集計 Excel の見出し | 2 段にする。「承認の区分」の下に「早出（承認不要）」「承認対象」（この 2 列を足すと時間外）、「原価の区分」の下に「うち移動（早出）」 |
| 22 | 損益画面 | 工種の一覧の最後に「移動（早出）」の行を出す。目標時間・見積金額は空欄、実績の時間と労務費だけ。進捗率の計算には入れない |
| 23 | 適用開始日を設定する人 | admin だけ（`system_settings` の今の権限のまま）。事務（office）は早出の条件を入力し終えたら admin に連絡する |
| 24 | 管理画面で出発時間を直す場所 | 「日報」タブの帳票出力の画面（`ExportReportModal`）。作業員×週の日ごとに出発時間の欄を並べ、現場①の目安の時刻も表示する |
| 25 | 「実績入力」の承認同期の不具合 | 今回の範囲に含めず、別の作業として直す（§8） |

---

## 2. 現状

- 早出は DB のトリガー `_task_records_set_early_overtime` が、`_calc_early_overtime_hours(start_time, end_time, overtime_hours)` で毎回求めている。08:00 より前の分はすべて `TaskRecords.early_overtime_hours` に入り、承認は不要（`supabase/migrations/20261105040000_compute_early_overtime_in_db.sql:22-61`）。
- 残業承認の時間は `_late_overtime_total`（時間外 − 早出）で、DB が保存済みの日報から求める（同 `:66-76`）。最新の `save_daily_report` は `20261120030000_daily_report_enforce.sql` にある。
- 画面側の計算は `calculateWorkHours`（`src/utils/workTimeUtils.ts:213-322`）。早出は「定時開始前に働いた時間」で、現場の条件は見ていない。
- `Projects` テーブルには住所・距離・移動時間の列が無い。
- 作業員×日付で 1 行の値は `WorkerDailyBreakSettings`（休憩の長さ）だけ。`save_daily_report` が日報と同じトランザクションで保存している（`20261120010000_daily_report_rpc_v2.sql:317`）。
- 管理画面の「実績入力」（`InputTab.jsx` → `useProjects.js` の `updateRecordField`、`src/hooks/useProjects.js:455-471`）で直せるのは日付・工種・作業員・時間数・備考だけで、`TaskRecords` を 1 項目ずつ直接更新している。**開始・終了時刻を直す画面は管理画面に無い**。「日報」タブ（`DailyReportTab.jsx`）は作業員を選んで帳票を出力するだけ。
- `system_settings` は作業員・事務も読めるが、書き込めるのは admin だけ（`supabase/migrations/20260710002406_phase2_remaining_tables_rls.sql:45-51`）。事務は office ロールでログインしている。

---

## 3. データ設計

### 3.1 `Projects` に追加する列

| 列 | 型 | 説明 |
|---|---|---|
| `site_address` | text（NULL 可） | 現場の住所。Google マップの経路リンクに使う |
| `site_distance_km` | numeric（NULL 可、0 以上） | 会社から現場までの距離。記録用。20km 未満で移動時間があれば画面で注意を出す |
| `travel_minutes` | integer（NULL 可、1 以上） | 片道の移動時間（分）。NULL でなければ遠方 |
| `work_start_allowed_time` | time（NULL 可、08:00 より前） | 作業開始可能時刻。NULL でなければ現場環境 |

### 3.2 `system_settings` に追加する列

| 列 | 型 | 説明 |
|---|---|---|
| `early_rule_start_date` | date（NULL 可） | 新しい早出ルールの適用開始日。NULL の間は今の扱い（すべて承認不要の早出）のまま |

### 3.3 新しいテーブル `WorkerDailyDepartures`（作業員×日付で 1 行）

| 列 | 型 | 説明 |
|---|---|---|
| `worker_name` | text | PK の一部（`TaskRecords` と同じく名前でひも付ける） |
| `date` | date | PK の一部 |
| `project_id` | bigint | 出発した先の現場（現場①）。`Projects.id` を参照 |
| `departure_time` | time | 会社を出た時刻 |
| `travel_hours` | numeric | 出発から現場①での作業開始までの時間（休憩を控除）。DB が求める |
| `early_ok_hours` | numeric | そのうち、承認不要の早出（目安以降・08:00 まで）。DB が求める |
| `early_unapproved_hours` | numeric | そのうち、承認が要る早出（目安より前）。DB が求める |
| `updated_at` | timestamptz | 版（楽観ロック用） |

- 休憩設定のテーブルに列を足さず、別のテーブルにする。意味が違うのと、休憩設定の RLS・RPC の扱いを変えないため。
- 現場①での作業開始は「その作業員・その日の `project_id` の行のうち、いちばん早い `start_time`」とする。
- 出発時刻が作業開始と同じか遅いときは保存を拒む。
- RLS は `WorkerDailyBreakSettings` に合わせる。書き込みは担当者と RPC だけ、作業員は自分の行を読むだけ（`20261120020000_daily_report_rls_tighten.sql:53` 以降と同じ形）。

### 3.4 `TaskRecords` の早出の列

| 列 | 意味（変更後） |
|---|---|
| `overtime_hours` | 時間外の合計（変更なし） |
| `early_overtime_hours` | **承認不要の早出**。適用開始日以降は、作業開始可能時刻以降・08:00 までの分だけになる。区分の無い現場では 0 |
| `early_unapproved_hours`（新規） | **承認が要る早出**。08:00 より前の分のうち、`early_overtime_hours` に入らなかった分 |

- 承認が要る時間外は、これまでどおり「`overtime_hours` − `early_overtime_hours`」になる。条件外の早出は自然に承認対象へ入るので、`_late_overtime_total` の式は変えない。
- 承認画面の内訳（早出・残業）は、`early_unapproved_hours` と、`overtime_hours − early_overtime_hours − early_unapproved_hours`（終業後の残業）で出す。
- `early_overtime_hours` の意味が「08:00 より前すべて」から「承認不要の分だけ」に変わる。§6 の帳票と、`splitRecordOvertime`（`workTimeUtils.ts:338`）の利用箇所を必ず見直す。

---

## 4. 計算（DB を正とする）

### 4.1 `TaskRecords` の早出（トリガーを差し替える）

`_calc_early_overtime_hours` に、日付と現場の作業開始可能時刻、適用開始日を渡せるようにする。

```
early_before_8 = 08:00 より前の時間（今の計算と同じ。時間外の合計を超えない）
if date < 適用開始日 or 適用開始日 IS NULL:
    early_ok = early_before_8, early_unapproved = 0          -- 今の扱い
elif 作業開始可能時刻 T がある:
    early_ok = max(start, T) から 08:00 までの時間（early_before_8 を超えない）
    early_unapproved = early_before_8 − early_ok
else:
    early_ok = 0, early_unapproved = early_before_8
```

- トリガーは `Projects` と `system_settings` を読むので `STABLE` にし、`SECURITY DEFINER` と `search_path` を付ける（作業員は `system_settings` を読めない可能性がある。実装時に RLS を確認する）。
- `Projects.work_start_allowed_time` や `travel_minutes` を後から変えても、トリガーだけでは既存の日報は変わらない。計算し直しは、事務の確認を経て RPC `recalc_project_early_overtime(p_project_id, p_from_date)` で行う（決定 #20）。
  - 対象: その現場の `TaskRecords`（`date >= greatest(p_from_date, 適用開始日)`）と、その現場を現場①とする `WorkerDailyDepartures`。
  - 承認: 対象の作業員×日付ごとに `_sync_overtime_approval` を呼ぶ。ただし `status = 'approved'` の申請は変えない（`_sync_overtime_approval` が承認済みを書き換えないかを実装時に確認し、書き換えるなら除外する条件を足す）。
  - 実行できるのは office と admin。確認の画面には、対象の期間・日報の件数・承認待ちが変わる件数を出す（件数は同じ RPC の `p_dry_run` で返す）。
- `system_settings.early_rule_start_date` は導入時に admin が 1 回設定する値とし、変更時の再計算は用意しない。

### 4.2 移動（`WorkerDailyDepartures`）

```
target = actual_departure_time または floor(((T または 08:00) − travel_minutes) / 15) × 15  -- 実際の出発時間。無ければ出発の目安（15 分単位に切り下げ）
first_start = 現場①での最初の start_time
travel_hours = departure から first_start までの時間 − 休憩の重なり
early_part = departure から min(first_start, 08:00) までの時間 − 休憩の重なり
early_unapproved_hours = departure から min(target, first_start, 08:00) までの時間（departure < target のときだけ）
early_ok_hours = early_part − early_unapproved_hours
```

- 移動時間（`travel_minutes`）が未設定の現場に出発時間が入ったとき（管理画面からなど）は、目安が無いので `early_part` をすべて承認が要る分にする。
- 適用開始日より前の日付は、出発時間を保存しない（画面にも欄を出さない）。
- 日々の時間外の合計と承認対象には、移動の分も入れる。`_late_overtime_total` を「`TaskRecords` の（時間外 − 承認不要の早出）の合計 ＋ `WorkerDailyDepartures.early_unapproved_hours`（project_id が一致する日）」に直す。
- 移動の時間は `TaskRecords.hours` に入れない。工種の実績を膨らませないため（決定 #13）。

### 4.3 保存の経路

- 作業員画面: `save_daily_report` の payload に `departure`（`{ project_id, departure_time }`、または消すときは `null`）を足す。休憩設定と同じく、日報と同じトランザクションで保存・再計算し、承認申請を同期する。旧画面の payload（`departure` キーが無い）は、出発時間に触れない。
- 管理画面: 新しい RPC `save_worker_departure(p_worker_name, p_date, p_project_id, p_departure_time, p_expected_updated_at)` を作り、担当者（office・admin）だけが実行できるようにする。内部で §4.2 を計算し、`_sync_overtime_approval` を呼ぶ。
- 「実績入力」（`updateRecordField`）で日付・作業員を変えたり行を消したりしても、承認申請は同期されない。これは今もある不具合で、本件の範囲には含めない（決定 #25、§8）。

### 4.4 画面側の計算

- `calculateWorkHours`（`workTimeUtils.ts:213`）に、作業開始可能時刻と適用開始日を渡せるようにする。`earlyOvertimeHours` を承認不要の分、`earlyUnapprovedHours` を承認が要る分として返す。画面の表示と下書き用であり、保存値は DB が決める。
- 移動の計算は純粋関数 `calculateDepartureHours(departure, firstStart, dateStr, travelMinutes, allowedStart, breakDurations)` を `workTimeUtils.ts` に足し、DB と同じ結果になることを Vitest で固定する。

---

## 5. 画面

### 5.1 工事基本設定（`MasterTab.jsx` の「工事基本設定」）

- 「早出の条件」の欄を基本情報の下に追加する: 現場の住所、距離（km）、片道の移動時間（分）、作業開始可能時刻。数値には `min="0"` を付ける。
- 住所の横に「Google マップで経路を見る」リンクを置く。`https://www.google.com/maps/dir/?api=1&origin=<会社の住所>&destination=<現場の住所>` を新しいタブで開くだけ。住所が空ならリンクを無効にする。
- 距離が 20km 未満で移動時間があれば、「距離が 20km 未満です。遠方の早出として扱います」と注意を出す。
- 出発の目安（例: 06:15）を読み取り専用で表示する。
- その横に「実際の出発時間（会社出発）」の欄を置く（決定 #5-2）。初期値は目安で、目安と違う時刻にしたときだけ `actual_departure_time` に保存する（目安と同じ・空欄なら NULL。移動時間を変えると目安に付いていく）。「目安に戻す」ボタンで NULL に戻す。遠方でない現場は入力できない。変えたら移動時間と同じく計算し直すか確認する。
- 作業員画面・帳票出力の画面では、実際の出発時間がある現場は「目安」の代わりに「出発時間 06:30」と表示し、警告・「出発時間を入れる」ボタンもその時刻を使う。
- 保存は既存のプロジェクト更新（`useProjects.js`）を経由する。
- 移動時間・作業開始可能時刻を変えて保存したとき、適用開始日以降の日報がその現場にあれば、`useConfirm()` で「計算し直しますか？」と確認する。開始日の入力欄（初期値は工期の開始日）と、対象の件数を出す。「はい」なら `recalc_project_early_overtime` を呼ぶ（§4.1）。

### 5.2 システム設定

- 「早出ルールの適用開始日」を追加する。空欄なら今の扱いのまま。設定できるのは admin だけ（office には読み取り専用で表示する）。

### 5.3 作業員画面（`WorkerApp.jsx`）

- 現場①が遠方で、日付が適用開始日以降なら、時間欄の上に「会社出発時間（早出の時のみ記入）」を出す。空欄で始まり、横に目安の時刻と「目安を入れる」ボタンを置く。
- 目安より早い時刻なら「目安より早い出発です。目安より前の分は職長の承認が必要です」と警告を出す。保存は止めない。
- 出発時刻が現場①の最初の開始時刻と同じか遅いときは、保存前に止める。
- 残業理由の欄（`WorkerApp.jsx:2550-2573`）の見出しを「承認が必要な時間外 X.XH の理由（任意）」に、注記を「条件内の早出は承認不要」に変える。表示の条件は「承認が要る時間（早出＋残業）> 0」にする。
- 早出・残業のバッジ（`WorkerApp.jsx:2480`, `2502`）は、承認不要の早出と承認が要る時間外に分けて出す。
- 職長の承認画面は「時間外 1.5H（うち早出 1.0H・残業 0.5H）」と内訳を出す。

### 5.4 管理画面の出発時間の修正（「日報」タブの `ExportReportModal.jsx`）

- 作業員・週を選ぶ画面に、その週の日ごとの「出発時間」の欄を並べる。各日に現場①の名前と、遠方なら目安の時刻を横に出す。現場①が遠方でない日や、適用開始日より前の日は入力できない。
- 保存は `save_worker_departure` を経由する（`useDailyReport.js` に関数を足し、コンポーネントから `supabase` を直接呼ばない）。保存後に出力する PDF・Excel には直した値が出る。

---

## 6. 帳票

### 6.1 就労日報（PDF: `WorkerReportPDF.jsx` / Excel: `excelExportUtils.js:621` 付近）

- 現場①の「現場名」と「時間」の間に「出発時間（早出の時のみ記入）」の行を足す。値は `WorkerDailyDepartures.departure_time`（無ければ空欄）。
- 作業手当欄（`workerReportModel.js:46-` / `overtimeReportUtils.js`）は、早出の行を出さず、「残業 X.XH」だけを出す。X は承認が要る時間外の合計（条件外の早出＋移動の承認が要る分＋終業後の残業）。承認されていなければ、今と同じく「（未承認）」を付ける。
- 備考の「9.5h（1.3人工）」は、その日の実働に移動時間（`travel_hours`）を足した値で出す。
- 注意書きの「手当対象作業：…早出・残業（残業予定時間を事前に報告のこと）」は見本のまま変えない。
- 適用開始日より前の日は、出発時間が空欄になり、早出は表示されない（決定 #15・#17。必要なら事務が Excel を手で直す）。

### 6.2 集計 Excel（`excelExportUtils.js:95`, `:183`）

- 時間外の列は見出しを 2 段にする（決定 #21）。

  | 時間外 | 承認の区分 |  | 原価の区分 |
  |---|---|---|---|
  |  | 早出（承認不要） | 承認対象 | うち移動（早出） |

  - 早出（承認不要）: `TaskRecords.early_overtime_hours + WorkerDailyDepartures.early_ok_hours`
  - 承認対象: 条件外の早出（作業・移動）＋終業後の残業。「早出（承認不要）」と足すと時間外になる
  - うち移動（早出）: `early_ok_hours + early_unapproved_hours`（移動のうち 08:00 より前の分）。承認の区分とは別の切り口の内訳
- 作業明細では、移動を作業項目「移動（早出）」、作業内容は空欄、時間は出発〜現場①開始として 1 行出す。

### 6.3 原価集計

- `calculateProjectsSummary`（`src/utils/projectUtils.js:148`）などの現場の人工・労務費の合計に、`WorkerDailyDepartures.travel_hours` を現場ごとに足す。工種の `actual`（同 `:157`）には足さない。
- ダッシュボード・管理シートの工種の一覧の最後に「移動（早出）」の行を出す。目標時間・見積金額は空欄、実績の時間と労務費だけを出し、進捗率（`calcWeightedProgress`）には入れない。工種の行と移動の行を足すと現場の合計になる（決定 #22）。

---

## 7. 実装の順番

1. **DB**: `Projects`・`system_settings` の列、`WorkerDailyDepartures`、トリガーの差し替え、`_late_overtime_total` の修正、`save_daily_report` の `departure` 対応、`save_worker_departure`、`recalc_project_early_overtime`。`src/types/supabase.ts` を作り直す。
2. **計算の純粋関数とテスト**: `workTimeUtils.ts` の `calculateWorkHours` 拡張と `calculateDepartureHours`。DB の計算と同じ例を Vitest で固定する（適用開始日の前後、T あり・なし、目安より早い出発、休憩の重なり）。
3. **管理画面**: 工事基本設定の 4 項目（住所と経路リンクを含む）と計算し直しの確認、システム設定の適用開始日。
4. **作業員画面**: 出発時間欄、警告、承認理由の欄と承認画面の内訳。
5. **帳票**: 就労日報（PDF・Excel）の新様式、集計 Excel の 4 列、作業明細の移動の行。
6. **原価集計**: 移動時間を現場の人工・労務費に入れ、損益画面に「移動（早出）」の行を出す。
7. **管理画面の出発時間の修正**（「日報」タブの帳票出力の画面）。
8. **ドキュメント**: `docs/design.md` の時間外の説明（479-484 行）とテーブル定義（235-236 行）、`docs/specs/database.md`、`docs/manuals/admin-manual.md` の 3.2.1 工事基本設定と時間外の説明（506・717 行）、作業員向けマニュアル・研修資料（`docs/training/`）の「早出は承認不要」の記述。

本番に入れる順番: DB → 画面の順にし、事務が施工中の現場に早出の条件を入力し終えてから、適用開始日を設定する。適用開始日が NULL の間は今の扱いのままなので、DB を先に入れても動きは変わらない。

---

## 8. 範囲外・実装時に確認すること

未決事項はすべて決定した（2026-11-30。決定 #19〜#25）。

### 範囲外（別の作業）

- **「実績入力」の承認同期**: `InputTab.jsx` → `updateRecordField` / `removeRecord`（`src/hooks/useProjects.js:449-471`）で日報の日付・作業員を変えたり行を消したりしても、`OvertimeApprovals`（と `WorkAllowanceApprovals`）が元の日付・作業員のまま残る。例: 作業員を A から B に付け替えると、A の承認待ちが残り、B には承認申請が立たない。今回の変更で承認対象に条件外の早出が加わるため、起きる場面が増える。「実績入力」の更新を DB 関数経由にし、変更前・変更後の両方の作業員×日付で承認申請を同期するよう、別のブランチで直す。

### 実装時に確認すること

- `_sync_overtime_approval` が承認済みの申請を書き換えるかどうか（決定 #20 では承認済みを変えない）。
- トリガーから `Projects`・`system_settings` を読むときの権限（`SECURITY DEFINER` で足りるか）。作業員は `system_settings` を読めることは確認済み。

---

## 9. 実装メモ（2026-11-30）

設計からの追加・細部の決め方。

- **マイグレーション** `supabase/migrations/20261130000000_early_overtime_conditions.sql`
  - `OvertimeApprovals.requested_early_hours` を追加した。承認画面の内訳（うち早出）を、日報を読まずに出すため。同期は `_sync_overtime_approval_from_records`（既存の `_sync_overtime_approval` を呼んだあと早出の内訳を入れる）。
  - `projects_directory`（作業員画面の現場一覧）に `travel_minutes` と `work_start_allowed_time` を足した。住所・距離は出さない。
  - `TaskRecords` の行が変わったら（管理画面の直接の修正・削除を含む）、その作業員・日付の出発時間の時間を求め直すトリガー `task_records_refresh_departure` を足した。
  - `delete_worker_project_day`（その日その現場の日報をまとめて消す）で、その現場への出発時間も消すようにした。
  - `WorkerDailyDepartures` は作業員・担当者とも SELECT だけを許し、書き込みは DB 関数だけ。
  - 休憩の時刻（10:00・12:00・15:00）と長さの標準は `_break_overlap_minutes` に持たせた（`workTimeUtils.ts` の `SEASON_RULES` の 2026-11-01 以降の規則と同じ）。就業規則を変えるときは両方を直す。
- **画面**
  - 作業員画面: 現場①の判定は「この現場の入力中のいちばん早い開始」と「他の現場の保存済みのいちばん早い開始」を比べる。出発時間を保存済みの現場は、現場①でなくなっても欄を出す（消せるようにするため）。
  - 出発時間の版（`updated_at`）を `save_daily_report` の `departure.expected_updated_at` で送り、事務が管理画面で直していたら競合（PT409）で止める。
  - 管理画面: 工事基本設定 `components/tabs/EarlyOvertimeConditions.jsx`、システム設定 `components/tabs/settings/EarlyRuleStartDateSetting.jsx`、帳票出力の画面 `components/WeekDepartureEditor.jsx`。
  - 就労日報（Excel）は、テンプレート `layout_react.json` をそのまま使い、読み込み時に現場①の「現場名」の下へ出発時間の行を差し込む（`excelExportUtils.js` の `insertDepartureRow`）。1 ページに収めるため、現場①の作業内容の行を 22px 低くした。
- **検証**: ローカルの PostgreSQL 17 に必要なテーブル・関数の仮の定義を作り、このマイグレーションを当てて、決定 #5・#10・#11・#18・#20 の例（目安 06:15（95 分を切り下げ）の 0.25h、作業開始可能時刻 06:00 で 05:00 開始の 1h、承認済みを変えない計算し直し、版の競合、適用開始日より前の拒否など）を確かめた。本番の Supabase には未適用。

- 出発の目安は 15 分単位に切り下げる（決定 #5 に追記）。画面は `workTimeUtils.ts` の `departureTargetMinutes`、DB は `_refresh_worker_departure` で同じ計算にしている。
- 工事基本設定の見出しを「作業開始可能時刻」から「早朝作業の開始可能時刻」に変えた（2026-12-01。現場から「08:00 開始の現場でも 08:00 より前しか入れられず紛らわしい」との意見）。欄の下に「08:00 開始の現場は空欄」と書き、08:00 以降を入れたときはエラーにせず空欄として扱う。列名 `work_start_allowed_time` と、この設計書の「作業開始可能時刻」という用語は変えていない。
- 決定 #6 を変えた（2026-12-01）。現場から「直行の日でも早出になることがある」との意見があり、直行の日でも早出になる場合は例外として出発時間を入れてよいことにした。作業員画面の説明から「自宅から直行した日は入れません」を消した（c5469da）。入力の欄・計算・DB は変えていない。
