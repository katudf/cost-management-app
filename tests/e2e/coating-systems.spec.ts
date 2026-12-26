import { LOGIN, db, expect, login, rows, test } from './helpers';

test('塗装仕様を直しても、画面に出ない塗り回数と代表製品が残る', async ({ page }) => {
  await rows(db.from('paint_process_roles').insert([
    { id: 1, name: '下塗', sort_order: 1 }, { id: 2, name: '上塗', sort_order: 2 },
  ]));
  await rows(db.from('paint_manufacturers').insert([{ id: 1, name: 'テスト塗料' }]));
  await rows(db.from('paint_products').insert([
    { id: 101, manufacturer_id: 1, process_role_id: 1, name: 'シーラーA' },
    { id: 102, manufacturer_id: 1, process_role_id: 2, name: '上塗B' },
  ]));
  await rows(db.from('coating_systems').insert([{ id: 201, name: '屋根シリコン', primary_product_id: 102 }]));
  await rows(db.from('coating_system_steps').insert([
    { coating_system_id: 201, step_order: 1, process_role_id: 1, product_id: 101, coat_count: 1 },
    { coating_system_id: 201, step_order: 2, process_role_id: 2, product_id: 102, coat_count: 2 },
  ]));

  await login(page, '/?mode=admin&tab=paint_db', LOGIN.office);
  await page.getByRole('button', { name: '塗装仕様', exact: true }).click();
  await expect(page.getByText('屋根シリコン')).toBeVisible();
  await page.getByRole('button', { name: '編集', exact: true }).click();
  const edit = page.getByRole('dialog', { name: '塗装仕様の編集' });
  await edit.getByPlaceholder('例: 橋梁 / 住宅屋根').fill('住宅屋根');
  await edit.getByRole('button', { name: '更新する' }).click();
  await expect(page.getByText('塗装仕様を更新しました')).toBeVisible();

  expect(await rows(db.from('coating_systems').select('target_use, primary_product_id').eq('id', 201)))
    .toEqual([{ target_use: '住宅屋根', primary_product_id: 102 }]);
  expect(await rows(db.from('coating_system_steps').select('product_id, coat_count').eq('coating_system_id', 201).order('step_order')))
    .toEqual([{ product_id: 101, coat_count: 1 }, { product_id: 102, coat_count: 2 }]);
});
