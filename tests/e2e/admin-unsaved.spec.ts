import type { Page } from '@playwright/test';
import { LOGIN, db, expect, login, rows, test } from './helpers';

const tab = (page: Page, name: string) => page.getByRole('navigation').first().getByRole('button', { name, exact: true });
const discardDialog = (page: Page) => page.getByRole('dialog', { name: '変更を破棄しますか？' });
const drafts = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('estimate-draft-v2:')));

test('見積の編集中に別のタブやホームへ移るときは確かめ、破棄したら退避も残らない', async ({ page }) => {
  await login(page, '/?mode=admin&tab=estimate', LOGIN.office);
  await page.getByRole('button', { name: /新規作成/ }).click();
  const title = page.getByLabel('工事名').first();
  await expect(title).toBeVisible();
  await tab(page, '日報').click(); // 何も変えていなければ聞かない
  await expect(title).toHaveCount(0);
  await tab(page, '見積').click();

  await title.fill('外壁の塗り替え');
  await expect.poll(() => drafts(page)).toHaveLength(1);
  await tab(page, '日報').click();
  const dialog = discardDialog(page);
  await expect(dialog).toContainText('「見積」に保存していない変更があります');
  await expect(dialog.getByRole('button', { name: '編集を続ける' })).toBeFocused();
  await page.keyboard.press('Enter'); // 押しすぎても破棄しない
  await expect(dialog).toHaveCount(0);
  await expect(title).toHaveValue('外壁の塗り替え');

  await page.getByTitle('トップページへ戻る').click();
  await page.keyboard.press('Escape');
  await expect(title).toHaveValue('外壁の塗り替え');

  await page.getByRole('button', { name: '一覧に戻る' }).click();
  await dialog.getByRole('button', { name: '編集を続ける' }).click();
  await tab(page, '日報').click();
  await dialog.getByRole('button', { name: '破棄して移動' }).click();
  await expect(title).toHaveCount(0);
  await page.waitForTimeout(1800); // 退避（1.5 秒後）が破棄した内容を書き戻さない
  expect(await drafts(page)).toEqual([]);
});

test('設定の保存していない入力は、中のタブを変えるときも確かめる', async ({ page }) => {
  await login(page, '/?mode=admin&tab=settings', LOGIN.admin);
  const days = page.getByRole('spinbutton').nth(1);
  await expect(page.getByRole('button', { name: '設定を反映する' })).toBeDisabled();
  const before = await days.inputValue();
  await days.fill('77');
  await page.getByRole('button', { name: '自社情報' }).click();
  await expect(discardDialog(page)).toContainText('「基本設定」');
  await discardDialog(page).getByRole('button', { name: '破棄して移動' }).click();

  const name = page.locator('input[value="テスト塗装"]');
  await expect(name).toBeVisible();
  await page.getByRole('button', { name: '基本設定' }).click(); // 破棄した値は残らない
  await expect(days).toHaveValue(before);
  await expect(page.getByRole('button', { name: '設定を反映する' })).toBeDisabled();

  await days.fill('45');
  await page.getByRole('button', { name: '設定を反映する' }).click();
  await expect(page.getByTestId('save-status').last()).toHaveAttribute('data-status', 'saved');
  await tab(page, '日報').click(); // 保存したあとは聞かない
  await expect(days).toHaveCount(0);
  expect(await rows(db.from('system_settings').select('est_default_valid_days').eq('id', 1).single())).toEqual({ est_default_valid_days: 45 });
  await rows(db.from('system_settings').update({ est_default_valid_days: Number(before) }).eq('id', 1));
});

test('自社情報を直しかけでログアウトしようとすると確かめる', async ({ page }) => {
  await login(page, '/?mode=admin&tab=settings', LOGIN.admin);
  await page.getByRole('button', { name: '自社情報' }).click();
  const name = page.locator('input[value="テスト塗装"]');
  await name.fill('直しかけ塗装');
  await page.getByRole('button', { name: 'ログアウト' }).click();
  await discardDialog(page).getByRole('button', { name: '編集を続ける' }).click();
  await expect(page.locator('input[value="直しかけ塗装"]')).toBeVisible();
  await page.getByRole('button', { name: 'ログアウト' }).click();
  await discardDialog(page).getByRole('button', { name: '破棄して移動' }).click();
  await expect(page.getByLabel('ログインID（またはメールアドレス）')).toBeVisible();
});
