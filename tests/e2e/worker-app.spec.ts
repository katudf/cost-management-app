import type { Page } from '@playwright/test';
import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

/** 日本時間の今日 */
const today = () => new Date(Date.now() + 9 * 60 * 60000).toISOString().slice(0, 10);
const addRecord = (workerName: string, projectId: number, taskId: number) => rows(db.from('TaskRecords').insert({
  project_id: projectId, project_task_id: taskId, worker_name: workerName, date: today(), start_time: '08:00', end_time: '12:00', hours: 4,
}));

/** 「未送信」の表示 */
const unsent = (page: Page) => page.locator('[data-testid="submit-status"][data-status="unsent"]');

test('作業項目を長押しで並び替え、開き直しても順番が残る', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  const handles = page.getByRole('button', { name: /長押しでドラッグして並び替え/ });
  await expect(handles).toHaveText(['下地処理', '上塗り']);

  // 2 つの項目が、固定のヘッダーと送信欄に隠れずに見える高さにする
  await page.setViewportSize({ width: 390, height: 1600 });
  await handles.nth(1).click({ trial: true });
  const from = (await handles.nth(0).boundingBox())!;
  const to = (await handles.nth(1).boundingBox())!;
  // 長押しする前に動かしたときは、並び替えない（画面を送る動き）
  await page.mouse.move(from.x + 40, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 40, to.y + 10, { steps: 4 });
  await page.waitForTimeout(400);
  await page.mouse.up();
  await expect(handles).toHaveText(['下地処理', '上塗り']);

  await page.mouse.move(from.x + 40, from.y + 10);
  await page.mouse.down();
  await expect(page.locator('[data-task-tile-id="1"]')).toHaveClass(/border-emerald-400/); // 長押しで持ち上がる
  await page.mouse.move(to.x + 40, to.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(handles).toHaveText(['上塗り', '下地処理']);
  await expect(unsent(page)).toHaveCount(0); // 並び替えだけでは未送信にしない

  await page.reload();
  await expect(handles).toHaveText(['上塗り', '下地処理']);
});

test('日報を PDF で保存でき、印刷用の画面も開く', async ({ page }) => {
  await addRecord(WORKER_NAME, SITE.bridge.id, 1);
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  const choose = async (name: RegExp) => {
    await page.getByRole('button', { name: 'メニュー' }).click();
    await page.getByRole('menuitem', { name }).click();
  };
  const popup = page.waitForEvent('popup');
  await choose(/日報を表示・印刷/);
  await expect((await popup).locator('body')).toContainText(SITE.bridge.name);

  const download = page.waitForEvent('download', { timeout: 30_000 });
  await choose(/日報をPDFで保存/);
  expect((await download).suggestedFilename()).toMatch(/作業.*三郎.*\.pdf$/);
  await expect(page.getByText('日報PDFを保存しました')).toBeVisible();
});

test('作業手当を職長が承認すると、作業員にお知らせが出て「確認した」で消える', async ({ page, browser }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await page.getByRole('button', { name: /^定時/ }).first().click();
  await page.getByLabel('作業手当の対象').first().check();
  await submitButton(page).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');

  const foreman = await browser.newPage();
  await login(foreman, '/?mode=worker', LOGIN.foreman);
  await openSite(foreman, SITE.bridge);
  await expect(foreman.getByText('承認待ちの作業手当（1件）')).toBeVisible();
  await foreman.getByRole('button', { name: '承認', exact: true }).click();
  await expect(foreman.getByText('作業手当を承認しました。')).toBeVisible();
  await expect(foreman.getByText(/承認待ちの作業手当/)).toHaveCount(0);
  await foreman.close();

  await page.reload();
  await expect(page.getByText('承認されました（1件）')).toBeVisible();
  await page.getByRole('button', { name: '確認した' }).click();
  await expect(page.getByText(/承認されました/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: /^定時/ }).first()).toBeVisible();
  await expect(page.getByText(/承認されました/)).toHaveCount(0);
});

test('担当者が入力する作業員を切り替えると、その人の実績に変わる', async ({ page }) => {
  await addRecord(WORKER_NAME, SITE.warehouse.id, 3);
  await login(page, '/?mode=worker', LOGIN.office);
  const who = page.getByLabel('入力する作業員', { exact: true });
  const entered = page.getByText('入力済み現場').locator('..');
  await expect(who.locator('option:checked')).toHaveText('職長 次郎');
  await expect(entered).toContainText('0');

  await openSite(page, SITE.bridge);
  await page.getByRole('button', { name: /^定時/ }).first().click();
  await who.selectOption({ label: WORKER_NAME });
  const dialog = page.getByRole('dialog', { name: '作業員の切り替え' });
  await dialog.getByRole('button', { name: 'キャンセル' }).click(); // やめたら変わらない
  await expect(who.locator('option:checked')).toHaveText('職長 次郎');
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');

  await who.selectOption({ label: WORKER_NAME });
  await dialog.getByRole('button', { name: '破棄して切替' }).click();
  await expect(who.locator('option:checked')).toHaveText(WORKER_NAME);
  await expect(entered).toContainText('1');
  await expect(unsent(page)).toHaveCount(0);

  await page.reload(); // 前回選んだ作業員のまま開く
  await expect(who.locator('option:checked')).toHaveText(WORKER_NAME);
  await expect(entered).toContainText('1');
  expect(await rows(db.from('TaskRecords').select('worker_name'))).toEqual([{ worker_name: WORKER_NAME }]);
});
