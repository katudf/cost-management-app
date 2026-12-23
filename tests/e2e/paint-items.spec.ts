import { LOGIN, db, expect, login, rows, signInApi, test } from './helpers';

const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

/** 塗料のマスタと仕入先台帳。TRUNCATE で消えるマスタも、ここで入れ直す */
const seed = async () => {
  await rows(db.from('paint_process_roles').insert([{ id: 1, name: '下塗', sort_order: 2 }, { id: 2, name: '上塗', sort_order: 4 }]));
  await rows(db.from('paint_manufacturers').insert([{ id: 1, name: 'テスト塗料' }]));
  await rows(db.from('paint_products').insert([
    { id: 101, manufacturer_id: 1, process_role_id: 1, name: 'さび止めA' },
    { id: 102, manufacturer_id: 1, process_role_id: 2, name: '仕入のない上塗' },
  ]));
  const entry = (entry_date: string, item_name: string, unit_price: number, cost_element = '材料費') => ({
    entry_date, item_name, unit_price, amount_excl_tax: unit_price, quantity: 1, unit: '缶', cost_element, supplier_name: '仕入先X', entry_type: '仕入',
  });
  await rows(db.from('SupplierLedgerEntries').insert([
    entry(daysAgo(200), 'さび止めＡ　グレー　16kg', 9000),
    entry(daysAgo(20), 'さび止めA グレー 16kg', 12000),
    entry(daysAgo(10), 'さび止めA ブラウン 4kg', 4000),
    entry(daysAgo(5), 'ローラーバケット', 800),
    entry(daysAgo(5), 'ガソリン', 170, '経費'),
  ]));
};

test('台帳の品名を製品に結び付けると、製品の一覧と仕入の実績に単価が出る', async ({ page }) => {
  await seed();
  await login(page, '/?mode=admin&tab=paint_db', LOGIN.office);
  await page.getByRole('button', { name: '仕入の品名' }).click();
  await expect(page.getByRole('button', { name: '未分類 3' })).toBeVisible(); // 経費の行は出ない
  const row = (name: string) => page.getByRole('listitem').filter({ hasText: name });
  const dialog = page.getByRole('dialog', { name: '品名の振り分け' });

  await row('さび止めA グレー').getByRole('button', { name: '振り分ける' }).click();
  await expect(dialog.getByLabel('容量（不明なら空欄）')).toHaveValue('16'); // 品名から読み取る
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText('塗料製品を選んでください')).toBeVisible();
  await dialog.getByRole('textbox', { name: '塗料製品を絞り込み' }).fill('さび止め');
  await dialog.getByRole('combobox', { name: '塗料製品 *' }).selectOption('101');
  await dialog.getByLabel('種類 *').selectOption('塗料');
  await dialog.getByLabel('色').fill('グレー');
  await page.keyboard.press('Escape'); // 書きかけなら確かめる
  await page.getByRole('dialog', { name: '入力を破棄しますか？' }).getByRole('button', { name: '入力を続ける' }).click();
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toHaveCount(0);

  // 似た品名には候補が入る
  await expect(row('さび止めA ブラウン')).toContainText('さび止めA / 塗料 4kg / ブラウン');
  await row('さび止めA ブラウン').getByRole('button', { name: '振り分ける' }).click();
  await expect(dialog.getByLabel('色')).toHaveValue('ブラウン');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toHaveCount(0);

  await row('ローラーバケット').getByRole('button', { name: '振り分ける' }).click();
  await dialog.getByRole('radio', { name: '対象外にする' }).check();
  await dialog.getByLabel('対象外の理由 *').fill('塗料以外');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText('未分類の品名はありません。')).toBeVisible();
  await expect(page.getByRole('button', { name: '対象外 1' })).toBeVisible();

  await page.getByRole('button', { name: '塗料製品', exact: true }).click();
  await expect(page.getByRole('row', { name: /仕入のない上塗/ })).toBeVisible();
  await page.getByLabel('直近1年に仕入あり').check();
  await expect(page.getByRole('row', { name: /仕入のない上塗/ })).toHaveCount(0);
  const product = page.getByRole('row', { name: /さび止めA/ });
  await expect(product).toContainText('¥12,000');
  await expect(product).toContainText('塗料 16kg ほか1種');

  await product.getByRole('button', { name: '仕入の実績' }).click();
  const history = page.getByRole('dialog', { name: '仕入の実績' });
  const pack = history.getByRole('region', { name: '塗料 16kg' });
  await expect(pack).toContainText('¥9,000〜¥12,000');
  await expect(pack).toContainText('¥750/kg');
  await pack.getByRole('button', { name: /塗料 16kg/ }).click();
  await expect(pack.getByRole('row', { name: /仕入先X/ })).toHaveCount(2);

  // 明細から振り分けを直すと、実績も変わる
  await pack.getByRole('button', { name: 'この品名の振り分けを直す' }).first().click();
  await dialog.getByLabel('種類 *').selectOption('セット');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(history.getByRole('region', { name: 'セット 16kg' })).toBeVisible();
  await expect(pack).toHaveCount(0);
});

test('振り分けの途中で新しい製品を登録できる。備考と規格認証は編集しても残る', async ({ page }) => {
  await seed();
  await rows(db.from('paint_standards').insert([{ id: 901, standard_type: 'JIS', code: 'K 5551' }]));
  await rows(db.from('paint_product_standards').insert([{ product_id: 101, standard_id: 901 }]));
  await login(page, '/?mode=admin&tab=paint_db', LOGIN.admin);
  await page.getByRole('button', { name: '仕入の品名' }).click();
  await page.getByRole('listitem').filter({ hasText: 'さび止めA グレー' }).getByRole('button', { name: '振り分ける' }).click();
  const dialog = page.getByRole('dialog', { name: '品名の振り分け' });
  await dialog.getByRole('combobox', { name: '塗料製品 *' }).selectOption('new');
  await dialog.getByLabel('新しい製品名 *').fill('さび止めA');
  await dialog.getByLabel('メーカー *').selectOption({ label: 'テスト塗料' });
  await dialog.getByLabel('工程区分 *').selectOption({ label: '下塗' });
  await dialog.getByLabel('種類 *').selectOption('塗料');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(page.getByText('同じ名前の製品が登録済みです')).toBeVisible();
  await dialog.getByLabel('新しい製品名 *').fill('さび止めB');
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: '塗料製品', exact: true }).click();
  await expect(page.getByRole('row', { name: /さび止めB/ })).toContainText('¥12,000');
  await page.getByRole('row', { name: /さび止めA/ }).getByRole('button', { name: '編集' }).click();
  const edit = page.getByRole('dialog', { name: '塗料製品の編集' });
  await edit.getByLabel('備考').fill('シャッターで使用');
  await edit.getByRole('button', { name: '更新する' }).press('Enter'); // 前の操作のお知らせが重なっていても押せるように
  await expect(edit).toHaveCount(0);
  await expect(page.getByRole('row', { name: /さび止めA/ })).toContainText('シャッターで使用');
  expect(await rows(db.from('paint_product_standards').select('standard_id').eq('product_id', 101))).toEqual([{ standard_id: 901 }]);
});

test('作業員は、API から直接でも仕入単価と品名を読めず、振り分けもできない', async () => {
  await seed();
  await rows(db.from('paint_product_packages').insert([{ id: 501, product_id: 101, kind: '塗料', size_value: 16, size_unit: 'kg' }]));
  await rows(db.from('paint_item_aliases').insert([{ item_key: 'さび止めAグレー16kg', sample_name: 'さび止めA グレー 16kg', package_id: 501 }]));
  const office = await signInApi(LOGIN.office);
  expect(await rows(office.from('paint_package_prices').select('latest_price'))).toEqual([{ latest_price: 12000 }]);
  const worker = await signInApi(LOGIN.worker);
  for (const table of ['paint_package_prices', 'paint_purchase_lines', 'paint_item_summaries', 'paint_item_aliases']) {
    expect(await rows(worker.from(table).select('*')), table).toEqual([]);
  }
  const { error } = await worker.rpc('classify_paint_item', { p_item_key: 'x', p_sample_name: 'x', p_excluded_reason: '塗料以外' });
  expect(error?.code).toBe('42501');
});
