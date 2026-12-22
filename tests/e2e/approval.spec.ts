import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

test('作業員の残業を職長が承認する', async ({ page, browser }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await page.getByRole('button', { name: /^定時/ }).first().click();
  // 定時の後の続き（終わりは 19 時）を残業にする
  await page.getByLabel('終了時刻（時）').first().selectOption('19');
  await page.getByPlaceholder(/天候による作業遅れ/).fill('雨の遅れを取り戻すため');
  await submitButton(page).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');

  const approval = () => rows(db.from('OvertimeApprovals').select('worker_name, status, reason, requested_hours').single());
  expect(await approval()).toMatchObject({ worker_name: WORKER_NAME, status: 'pending', reason: '雨の遅れを取り戻すため' });

  const context = await browser.newContext({ serviceWorkers: 'block' });
  const foreman = await context.newPage();
  await login(foreman, '/?mode=worker', LOGIN.foreman);
  await openSite(foreman, SITE.bridge);
  await expect(foreman.getByText('承認待ちの時間外（1件）')).toBeVisible();
  await expect(foreman.getByText('雨の遅れを取り戻すため')).toBeVisible();
  await foreman.getByRole('button', { name: '承認', exact: true }).click();
  await expect(foreman.getByText('残業を承認しました。')).toBeVisible();
  expect(await approval()).toMatchObject({ status: 'approved' });
  await context.close();
});

test('管理者が、自分あての見積を承認する', async ({ page }) => {
  await login(page, '/?mode=admin', LOGIN.admin);
  await page.getByRole('button', { name: /^見積/ }).first().click();
  await page.getByText('テスト見積').first().click();
  await page.getByRole('button', { name: '承認', exact: true }).click();
  await page.getByRole('button', { name: '承認する', exact: true }).click();
  await expect.poll(async () => (await rows(db.from('estimates').select('status, approved_by').eq('id', 1).single())))
    .toEqual({ status: 'approved', approved_by: '管理 一郎' });
});
