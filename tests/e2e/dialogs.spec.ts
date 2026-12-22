import type { Page } from '@playwright/test';
import { LOGIN, WORKER_NAME, db, expect, login, rows, test } from './helpers';

const tab = (page: Page, name: string) => page.getByRole('navigation').first().getByRole('button', { name, exact: true });
const discard = (page: Page) => page.getByRole('dialog', { name: '入力を破棄しますか？' });

test('従業員の編集は、書きかけなら確かめてから閉じ、Tab は画面の中だけを回る', async ({ page }) => {
  await login(page, '/?mode=admin&tab=workers', LOGIN.admin);
  await page.getByRole('button', { name: /追加/ }).first().click();
  const dialog = page.getByRole('dialog', { name: '新規作業員の追加' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Shift+Tab'); // 最初から前へ戻ると、最後のボタンへ回る
  await expect(dialog.getByRole('button', { name: '保存する' })).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await dialog.evaluate((el) => el.contains(document.activeElement)), 'フォーカスが画面の外に出た').toBe(true);
  await page.keyboard.press('Escape'); // 何も入れていなければ聞かない
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: /追加/ }).first().click();
  const name = dialog.getByPlaceholder('例: 佐藤 太郎');
  await name.fill('新人 四郎');
  await page.keyboard.press('Escape');
  await expect(discard(page).getByRole('button', { name: '入力を続ける' })).toBeFocused();
  await page.keyboard.press('Escape'); // 上の確認だけが閉じる
  await expect(discard(page)).toHaveCount(0);
  await expect(name).toHaveValue('新人 四郎');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await discard(page).getByRole('button', { name: '破棄して閉じる' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: /追加/ }).first().click();
  await expect(name).toHaveValue(''); // 前の入力は残らない
  await name.fill('新人 四郎');
  await dialog.getByRole('combobox').filter({ hasText: '正社員' }).selectOption({ label: '正社員' });
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('新人 四郎').first()).toBeVisible();
});

test('在庫の書きかけは、背景を押しても確かめてから閉じる', async ({ page }) => {
  await login(page, '/?mode=inventory', LOGIN.worker);
  await page.getByRole('button', { name: /追加/ }).first().click();
  const dialog = page.getByRole('dialog', { name: '在庫を追加' });
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: /追加/ }).first().click();
  await dialog.locator('input[list="inv-name-list"]').fill('さび止め');
  await page.mouse.click(5, 5);
  await discard(page).getByRole('button', { name: '入力を続ける' }).click();
  await dialog.getByRole('button', { name: '保存する' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('さび止め').first()).toBeVisible();
  expect(await rows(db.from('InventoryItems').select('name'))).toEqual([{ name: 'さび止め' }]);
});

test('見積の削除は「キャンセル」を選んだ状態で開き、保存状態が画面に出る', async ({ page }) => {
  await login(page, '/?mode=admin&tab=estimate', LOGIN.office);
  await page.getByRole('button', { name: '削除', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: '見積書を削除しますか？' });
  await expect(dialog).toContainText('261201-0001-001');
  await expect(dialog.getByRole('button', { name: 'キャンセル' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('261201-0001-001')).toBeVisible();

  await page.getByRole('button', { name: /新規作成/ }).click();
  const status = page.getByTestId('save-status');
  await expect(page.getByLabel('工事名').first()).toBeVisible();
  await expect(status).toHaveAttribute('data-status', 'none');
  await page.getByLabel('工事名').first().fill('外壁の塗り替え');
  await expect(status).toHaveText('保存していない変更があります');
});

test('自社情報は、変更あり・保存しましたの順に出る', async ({ page }) => {
  await login(page, '/?mode=admin&tab=settings', LOGIN.admin);
  await page.getByRole('button', { name: '自社情報' }).click();
  const name = page.getByPlaceholder('例: 株式会社○○建設');
  await expect(name).toHaveValue('テスト塗装');
  await name.fill('テスト塗装工業');
  const status = page.getByTestId('save-status');
  await expect(status).toHaveText('保存していない変更があります');
  await page.getByRole('button', { name: '自社情報を保存' }).click();
  await expect(status).toHaveText(/保存しました \d+:\d\d/);
  await tab(page, '日報').click(); // 保存したので聞かない
  await expect(name).toHaveCount(0);
});

test('日報の出力画面の出発時間は、保存していなければ確かめてから閉じる', async ({ page }) => {
  const today = new Date(Date.now() + 9 * 60 * 60000).toISOString().slice(0, 10);
  await rows(db.from('Projects').update({ travel_minutes: 60 }).eq('id', 1));
  await rows(db.from('TaskRecords').insert({ project_id: 1, project_task_id: 1, worker_name: WORKER_NAME, date: today, start_time: '08:00', end_time: '17:00', hours: 7.5 }));
  await login(page, '/?mode=admin&tab=daily_report', LOGIN.office);
  await page.getByRole('row', { name: new RegExp(WORKER_NAME) }).getByRole('checkbox').check();
  await page.getByRole('button', { name: /名分を出力/ }).click();
  const dialog = page.getByRole('dialog', { name: '就労日報の出力' });
  const time = dialog.getByLabel(`${today} の会社出発時間`, { exact: true });
  await time.fill('06:15');
  await page.keyboard.press('Escape');
  await discard(page).getByRole('button', { name: '入力を続ける' }).click();
  await expect(time).toHaveValue('06:15');
  await dialog.getByRole('button', { name: `${today} の会社出発時間を保存` }).click();
  await expect(page.getByText(/の出発時間を保存しました/)).toBeVisible();
  await page.keyboard.press('Escape'); // 保存したので聞かない
  await expect(dialog).toHaveCount(0);
});

test('差し戻しの理由は、書きかけなら確かめてから閉じる', async ({ page }) => {
  await login(page, '/?mode=admin&tab=estimate', LOGIN.admin);
  await page.getByRole('button', { name: /承認依頼: 261201-0001-001/ }).click();
  await page.getByRole('button', { name: '差し戻し', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'この見積を差し戻しますか？' });
  const reason = dialog.getByPlaceholder(/差し戻し理由/);
  await expect(reason).toBeFocused();
  await page.keyboard.press('Escape'); // 空なら聞かない
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '差し戻し', exact: true }).click();
  await reason.fill('単価を見直してください');
  await page.keyboard.press('Escape');
  await discard(page).getByRole('button', { name: '入力を続ける' }).click();
  await expect(reason).toHaveValue('単価を見直してください');
  await dialog.getByRole('button', { name: '差し戻す' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await rows(db.from('estimates').select('status').eq('id', 1).single())).toEqual({ status: 'returned' });
});
