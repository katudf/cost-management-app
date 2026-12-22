# 自動の画面テスト（E2E）

ログインして日報を送る・承認する、といった流れを、本物の画面と DB で通して確かめるテスト。
手元の PC（または GitHub の CI）の中だけで動く専用の Supabase を使い、**本番には接続しない**。

## 動かし方

Docker Desktop を起動してから:

```bash
npm run e2e:start   # テスト用の Supabase を起動（初回は数分）
npm run test:e2e    # テストを流す（1分ほど）
npm run e2e:stop    # 終わったら止める（テスト用の DB も消える）
```

- マイグレーションを足した・変えたときは `npm run e2e:reset` で DB を作り直す。
- 失敗したら `test-results/` に画面の写真と記録が残る。`npx playwright show-trace <trace.zip>` で操作を 1 つずつ見られる。
- PR と main への push では、CI（`.github/workflows/e2e.yml`）が同じテストを流す。

## 確かめていること（`tests/e2e/`）

| ファイル | 内容 |
|---|---|
| `worker-report.spec.ts` | 日報の送信と再読み込み／電波が無いときの下書きと再送／保存後に応答だけ失われたときに二重に入らない／職長・作業員は金額を画面でも API でも読めない |
| `worker-header.spec.ts` | 幅 320px のスマホで名前が切れず、メニューの項目を押せる（横向きの低い画面でも）／メニューを閉じる操作で書きかけの日報が送信されない／前回の作業をコピーして送る |
| `worker-progress.spec.ts` | 職長が進捗を段階のボタンと「−」「＋」で入れて送り、DB に入る／作業員には出ない |
| `worker-tomorrow.spec.ts` | 明日の現場・一緒の人・会社出発が出る／配置表が変わると読み直し、現場が無ければ次の現場を出す／電波が無いときは前の内容と断って出す |
| `worker-app.spec.ts` | 作業項目の長押しでの並び替え／日報の PDF 保存と印刷用の表示／作業手当の承認と「承認されました」のお知らせ／担当者の作業員の切替 |
| `approval.spec.ts` | 作業員の残業を職長が承認する／管理者が自分あての見積を承認する |
| `admin.spec.ts` | 契約金額の入力と粗利／完了した現場の損益／作業員のログインでは管理画面を使えない |

## 仕組み

- 接続先: `http://127.0.0.1:55421`。画面は `http://localhost:5183` に専用の開発サーバーを立てる（ふだんの 5173 とは別。`.env` の接続先は使わない）。
- 本番へつながないための守り:
  - 接続先が手元の PC でなければ、始める前に止まる（`stackEnv.ts`）
  - 外への通信はすべて止め、本番の Supabase へ出ようとしたテストは失敗にする（`helpers.ts`）
  - DB の中の LINE WORKS の送信先は、無効な宛先に置き換えてある（`stack/baseline.sql`）
- テストの前に毎回、DB を空にして同じ初期データを入れる（`stack/test-support.sql` の `e2e_reset`。テスト用の DB にしか無い）。利用者は `e2e-admin`・`e2e-office`・`e2e-foreman`・`e2e-worker`。
- テストは 1 つの DB を共有するので、1 本ずつ順番に流す。

### DB の作り方

最初のマイグレーションが空で、`supabase/migrations` だけでは DB をゼロから作れない。そのため、次の順に重ねる（`scripts/e2e-stack.mjs`）。

1. `stack/baseline.sql` … 本番の構造だけを書き出したもの（データなし）
2. `stack/test-support.sql` … 固定の設定行と、初期データへ戻す関数
3. `supabase/migrations` のうち、baseline より新しいものと、書き出した時点で本番に未適用だったもの（`NOT_IN_BASELINE`）

新しいマイグレーションは 3 で自動的に入るので、ふだん baseline を作り直す必要はない。作り直すときは:

```bash
node scripts/e2e-stack.mjs baseline <本番に適用済みの最後のマイグレーションの番号>
```

本番の構造を読むだけで、変更はしない。リポジトリは公開なので、秘密の値らしい行があれば書き出しを中止する。そのあと `NOT_IN_BASELINE` を見直す。

## テストを足すとき

- 要素は、見出し・ボタンの名前・ラベルで探す（クラス名や並び順で探さない。以前の E2E はそれで壊れた）。
- 画面の表示だけでなく、`db` で DB に入った値も確かめる。
- 権限は `signInApi` で、その人のログインで API を呼んで確かめる。
