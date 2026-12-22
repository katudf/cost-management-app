import type { Page } from '@playwright/test';
import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

/** 日本時間の今日から days 日後 */
const dayAfter = (days: number) => new Date(Date.now() + (9 * 60 + days * 24 * 60) * 60000).toISOString().slice(0, 10);
const addRecord = (over: object = {}) => rows(db.from('TaskRecords').insert({
  project_id: SITE.warehouse.id, project_task_id: 3, worker_name: WORKER_NAME, date: dayAfter(0), start_time: '08:00', end_time: '12:00', hours: 3.75, ...over,
}));
const siteSelect = (page: Page) => page.getByRole('combobox').filter({ hasText: '現場を選ぶ' });
const tile = (page: Page, label: string) => page.getByText(label, { exact: true }).locator('..');
const preset = (page: Page, name: RegExp) => page.getByRole('button', { name }).first();

test('本日サマリーに合計が出て、入力済みの現場を押すとその現場に切り替わる', async ({ page }) => {
  await addRecord();
  await login(page, '/?mode=worker', LOGIN.worker);
  await expect(tile(page, '入力済み現場')).toContainText('1');
  await openSite(page, SITE.bridge);
  await preset(page, /^午後/).click();
  await expect(tile(page, '合計時間')).not.toContainText('3.8'); // 入力中の時間も足す
  await expect(submitButton(page)).toContainText('本日合計');

  const chip = page.getByText('この日に入力済みの現場').locator('..').getByText(SITE.warehouse.name);
  const dialog = page.getByRole('dialog', { name: '現場の切り替え' });
  await chip.click();
  await dialog.getByRole('button', { name: 'キャンセル' }).click(); // やめたら変わらない
  await expect(siteSelect(page)).toHaveValue(String(SITE.bridge.id));
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');
  await chip.click();
  await dialog.getByRole('button', { name: '破棄して切替' }).click();
  await expect(siteSelect(page)).toHaveValue(String(SITE.warehouse.id));
  await expect(page.getByLabel('開始時刻（時）').first()).toHaveValue('08');

  await page.getByRole('button', { name: '翌日に移動' }).click();
  await expect(page.getByLabel('作業日', { exact: true })).toHaveValue(dayAfter(1));
  await expect(page.getByText('この日はまだ入力がありません')).toBeVisible();
});

test('残業の理由とメモを入れて送ると残り、承認者の名前が出る', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await expect(page.getByText(/承認が必要な時間外/)).toHaveCount(0);
  await preset(page, /^定時/).click();
  await page.getByLabel('終了時刻（時）').first().selectOption('19');
  await expect(page.getByText('承認者：職長 次郎（職長）')).toBeVisible();
  await page.getByPlaceholder(/天候による/).fill('雨の遅れ');
  await page.getByPlaceholder('メモ（任意）').first().fill('足場の下');
  await submitButton(page).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
  await page.reload();
  await expect(page.getByPlaceholder(/天候による/)).toHaveValue('雨の遅れ');
  await expect(page.getByPlaceholder('メモ（任意）').first()).toHaveValue('足場の下');
});

test('職長には、本日サマリーに承認待ちの件数が出る', async ({ page }) => {
  await rows(db.from('OvertimeApprovals').insert({ project_id: SITE.bridge.id, worker_name: WORKER_NAME, date: dayAfter(0), requested_hours: 2, reason: '雨の遅れ', status: 'pending' }));
  await login(page, '/?mode=worker', LOGIN.foreman);
  await openSite(page, SITE.bridge);
  await expect(page.getByText('承認待ちが1件あります')).toBeVisible();
  await expect(page.getByText('承認待ちの時間外（1件）')).toBeVisible();
  await openSite(page, SITE.warehouse); // 職長でない現場では出さない
  await expect(page.getByText('承認待ちが1件あります')).toHaveCount(0);
  await expect(page.getByText('承認待ちの時間外（1件）')).toHaveCount(0);
});

test('会社出発時間は「目安を入れる」で入り、早すぎると承認が要ると出る', async ({ page }) => {
  await rows(db.from('Projects').update({ travel_minutes: 60 }).eq('id', SITE.bridge.id));
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^定時/).click();
  await page.getByRole('button', { name: '目安を入れる' }).click();
  await expect(page.getByLabel('会社出発時間（時）')).not.toHaveValue('');
  await expect(page.getByText(/より早い出発です/)).toHaveCount(0);
  await page.getByLabel('会社出発時間（時）').selectOption('05');
  await expect(page.getByText(/目安より早い出発です/)).toBeVisible();
});

test('作業項目の無い現場はそう知らせ、休みの画面とパスワード変更を開いて閉じられる', async ({ page }) => {
  const site = await rows(db.from('Projects').insert({ name: '項目なしの現場', status: '施工中', order: 3, customerId: 1 }).select('id').single());
  await login(page, '/?mode=worker', LOGIN.worker);
  await siteSelect(page).selectOption(String(site.id));
  await expect(page.getByText('この現場には作業項目がありません。')).toBeVisible();
  await expect(submitButton(page)).toHaveCount(0);

  await page.getByRole('button', { name: '休みを入れる' }).click();
  await expect(page.getByRole('dialog').first()).toBeVisible();
  await page.getByRole('dialog').first().getByRole('button', { name: '閉じる' }).first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'メニュー' }).click();
  await page.getByRole('menuitem', { name: 'パスワード変更' }).click();
  const dialog = page.getByRole('dialog', { name: 'パスワード変更' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(dialog).toHaveCount(0);
});
