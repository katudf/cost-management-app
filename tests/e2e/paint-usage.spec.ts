import { LOGIN, db, expect, login, rows, signInApi, test } from './helpers';

const seed = async () => {
  await rows(db.from('paint_process_roles').insert([{ id: 1, name: '下塗', sort_order: 2 }]));
  await rows(db.from('paint_manufacturers').insert([{ id: 1, name: 'テスト塗料' }]));
  await rows(db.from('paint_products').insert([
    { id: 101, manufacturer_id: 1, process_role_id: 1, name: 'シーラーA' },
    { id: 102, manufacturer_id: 1, process_role_id: 1, name: '値のない製品' },
  ]));
  await rows(db.from('paint_product_usage_rates').insert([
    { product_id: 101, sort_order: 2, rate_min: 0.2, rate_max: 0.4, unit: 'kg/㎡', coats: '合計(2回)', condition: 'スレート屋根', source_kind: '類似品' },
    { product_id: 101, sort_order: 1, rate_min: 0.12, rate_max: 0.15, unit: 'kg/㎡', coats: '1回あたり', method: 'ローラー',
      source_kind: '公式', source_name: '製品カタログ', source_url: 'https://example.com/a.pdf', source_date: '2026-04' },
  ]));
};
const saved = (id: number) => rows(db.from('paint_product_usage_rates')
  .select('sort_order, rate_min, rate_max, unit, coats, condition, source_kind').eq('product_id', id).order('sort_order'));

test('標準使用量を条件別に見て、直し、代表を入れ替える', async ({ page }) => {
  await seed();
  await login(page, '/?mode=admin&tab=paint_db', LOGIN.office);
  const row = page.getByRole('row', { name: /シーラーA/ });
  await expect(row).toContainText('0.12〜0.15 kg/㎡');
  await expect(row).toContainText('1回あたり ほか1件');

  await row.getByRole('button', { name: /0\.12〜0\.15/ }).click();
  const view = page.getByRole('dialog', { name: '標準使用量' });
  await expect(view.getByRole('listitem')).toHaveCount(2);
  await expect(view.getByRole('listitem').nth(1)).toContainText('スレート屋根');
  await expect(view.getByRole('listitem').nth(1)).toContainText('出典: 類似品');
  await expect(view.getByRole('link', { name: '製品カタログ' })).toHaveAttribute('href', 'https://example.com/a.pdf');
  await view.getByRole('button', { name: '閉じる' }).click();

  await row.getByRole('button', { name: '編集' }).click();
  const edit = page.getByRole('dialog', { name: '塗料製品の編集' });
  const first = edit.getByRole('group', { name: '使用量 1件目' });
  const second = edit.getByRole('group', { name: '使用量 2件目' });
  await first.getByLabel('使用量', { exact: true }).fill('0.13');
  await expect(first.getByLabel('出典の区分')).toHaveValue('社内'); // 資料の値ではなくなる
  await page.keyboard.press('Escape'); // 使用量だけの書きかけでも確かめる
  await page.getByRole('dialog', { name: '入力を破棄しますか？' }).getByRole('button', { name: '入力を続ける' }).click();
  await second.getByRole('button', { name: '代表にする' }).click();
  await edit.getByRole('button', { name: '使用量を追加' }).click();
  const third = edit.getByRole('group', { name: '使用量 3件目' });
  await third.getByLabel('上限（範囲のとき）').fill('0.5');
  await edit.getByRole('button', { name: '更新する' }).click();
  await expect(page.getByText('標準使用量の3件目: 使用量を入れてください')).toBeVisible();
  expect(await saved(101)).toHaveLength(2);
  await third.getByLabel('使用量', { exact: true }).fill('0.5');
  await third.getByLabel('下地・条件').fill('ALC');
  await edit.getByRole('button', { name: '更新する' }).press('Enter'); // お知らせが重なっていても押せるように
  await expect(edit).toHaveCount(0);

  await expect(row).toContainText('0.2〜0.4 kg/㎡');
  expect(await saved(101)).toEqual([
    { sort_order: 1, rate_min: 0.2, rate_max: 0.4, unit: 'kg/㎡', coats: '合計(2回)', condition: 'スレート屋根', source_kind: '類似品' },
    { sort_order: 2, rate_min: 0.13, rate_max: 0.15, unit: 'kg/㎡', coats: '1回あたり', condition: null, source_kind: '社内' },
    { sort_order: 3, rate_min: 0.5, rate_max: null, unit: 'kg/㎡', coats: null, condition: 'ALC', source_kind: null },
  ]);
});

test('MDファイルの一括登録でも標準使用量が入り、使えない単位は知らせる', async ({ page }) => {
  await seed();
  await login(page, '/?mode=admin&tab=paint_db', LOGIN.admin);
  await page.getByRole('button', { name: '製品を登録' }).click();
  const dialog = page.getByRole('dialog', { name: '塗料製品の登録' });
  const block = (name: string, unit: string) => `## ${name}\n- メーカー: テスト塗料\n- 工程区分: 下塗\n- 標準使用量: 0.16\n- 使用量単位: ${unit}\n`;
  await dialog.getByLabel('一括登録用MDファイルを選択').setInputFiles({
    name: 'a.md', mimeType: 'text/markdown', buffer: Buffer.from(`${block('取込A', 'kg/m2')}\n${block('取込B', '缶')}`),
  });
  await expect(dialog.getByText(/取込B.*使用量単位は/)).toBeVisible();
  await dialog.getByRole('button', { name: '1件を登録' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('row', { name: /取込A/ })).toContainText('0.16 kg/㎡');
});

test('作業員は標準使用量を読めるが、API から直接でも書き換えられない', async () => {
  await seed();
  const worker = await signInApi(LOGIN.worker);
  expect(await rows(worker.from('paint_product_usage_rates').select('rate_min').order('rate_min'))).toEqual([{ rate_min: 0.12 }, { rate_min: 0.2 }]);
  const { error } = await worker.rpc('save_paint_usage_rates', { p_product_id: 101, p_rates: [] });
  expect(error?.code).toBe('42501');
  await worker.from('paint_product_usage_rates').delete().eq('product_id', 101);
  expect(await saved(101)).toHaveLength(2);
});
