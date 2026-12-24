# 塗料の標準使用量を範囲と条件つきで登録する 設計

状態: 本番の DB に適用済み・初回の登録も済み（2026-12-24。有効な製品 227 件・使用量 484 件）。

マイグレーション: `supabase/migrations/20261228010000_paint_product_usage_rates.sql` / DB テスト: `scripts/test-paint-usage-rates-db.py` / 画面のテスト: `tests/e2e/paint-usage.spec.ts`

前提: [paint-from-ledger.md](paint-from-ledger.md) / [HANDOFF_paint_database.md](../HANDOFF_paint_database.md)

## 目的

メーカーの資料の使用量は「0.12〜0.15 kg/㎡」のような範囲で、下地・塗り方・回数によって値が違う。
これまでは 1 製品に数値 1 つしか持てなかったので、条件ごとに持てるようにする。

## DB

`paint_product_usage_rates`（1 製品に複数行）

| 列 | 備考 |
|---|---|
| product_id / sort_order | 並び順は 1 から。先頭が「代表」で、製品一覧と塗装仕様に出る |
| rate_min / rate_max | 1 つの値だけなら rate_max は NULL |
| unit | kg/㎡・g/㎡・L/㎡・mL/㎡ |
| coats | 値が何回分か（1回あたり・合計(2回) など）。資料に書かれていなければ NULL。合計を 1 回分に割らない |
| method / condition / note | 塗り方、下地・条件、メモ |
| source_kind / source_name / source_url / source_date | 出典。区分は 公式・公式資料の写し・計算・類似品・二次・社内 |

- 選択肢は `src/utils/constants.js` の `PAINT_USAGE_*` と CHECK 制約を同じ値にする
- 権限は `paint_products` と同じ（管理者・事務が書ける。作業員・閲覧者は参照のみ）。仕入単価を書かない
- 保存は `save_paint_usage_rates(product_id, rates)` で 1 製品ぶんをまとめて置き換える。1 件でも誤りがあれば元のまま残る
- `paint_products.standard_usage_rate` / `usage_rate_unit` の値はマイグレーションで移す（g は kg に換算）。
  列は残すが、画面はもう読み書きしない

## 画面

- **製品一覧**: 代表の値と回数、ほかの条件の件数。押すと条件別の値と出典を開く
- **登録・編集**: 「使用量を追加」で条件ごとに入れる。「代表にする」で先頭へ移す。
  値を書き換えると出典の区分が「社内」になる（資料の値ではなくなるため。選び直せる）
- **塗装仕様**: 代表の値を出す
- **MD ファイルの一括登録**: 使用量は 1 つだけ。単位は決まったものだけを受け付ける（kg/m2 などの書き方はそろえる）

## 初回の登録（2026-12-24 時点）

- 2026-12-23 の調査（メーカーの資料。253 製品）と、ユーザーが記入した Excel から作る。227 製品・484 件。26 製品は値がない
- ユーザーが代表の値を変えた製品は、その値を「社内」として先頭に置き、資料の値も下に残す
- 登録に使うデータと SQL は `scratch/paint-usage/`（Git の対象外）。`make_sql.py` で `import.sql` ができる。
  1 トランザクションで、製品か件数が想定と違えば何も入れずに止まる
- 残りの確認は、登録したあとにユーザーが画面で直す

## 本番に出した順番

1. マイグレーションを 1 本だけ当てる（`db push` は使わない）
2. `import.sql` を 1 回だけ流す
3. 画面を公開する（先に公開すると、表がないので製品一覧が開けない）

ほかに、削除済みの 2 製品にも移した値が 1 件ずつ残っている（画面には出ない）
