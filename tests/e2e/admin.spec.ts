import { LOGIN, SITE, WORKER_NAME, db, expect, login, rows, test } from './helpers';

test('日報の実績が管理シートの損益と粗利に出て、契約金額を直せる', async ({ page }) => {
  // 下地処理（目標 75h）に 30h。人工単価は 4,000 円
  await rows(db.from('TaskRecords').insert({ project_id: 1, project_task_id: 1, worker_name: WORKER_NAME, date: '2026-12-01', hours: 30 }));
  await login(page, '/?mode=admin', LOGIN.office);
  await page.getByRole('button', { name: '現場管理' }).first().click();
  await page.getByText(SITE.bridge.name).first().click();

  const amount = page.getByLabel('契約金額（税抜・円）');
  await expect(amount).toHaveValue('2000000');
  await amount.fill('1500000');
  await amount.blur();
  await expect.poll(async () => (await rows(db.from('Projects').select('contract_amount').eq('id', 1).single())))
    .toEqual({ contract_amount: 1500000 });

  await page.getByRole('button', { name: '管理シート' }).click();
  const profit = page.getByRole('region', { name: '粗利' });
  await expect(profit).toContainText('¥1,380,000'); // 1,500,000 − 30h × 4,000
  await expect(profit).toContainText('92.0%');
  await expect(profit).toContainText('工事コードが未入力のため、材料費が入っていません');
});

test('完了した現場を開くと、明細を読み込んで一覧と同じ損益を出す', async ({ page }) => {
  await rows(db.from('TaskRecords').insert({ project_id: 1, project_task_id: 1, worker_name: WORKER_NAME, date: '2026-12-01', hours: 70 }));
  await rows(db.from('Projects').update({ status: '完了' }).eq('id', 1));
  await login(page, '/?mode=admin', LOGIN.admin);
  await page.getByRole('button', { name: '現場管理' }).first().click();
  // (75 − 70) × 4,000。日報の無い「上塗り」は入れない
  await expect(page.getByText('+¥20,000')).toBeVisible();
  await page.getByText(SITE.bridge.name).first().click();
  await page.getByRole('button', { name: '管理シート' }).click();
  await expect(page.getByText('日報の無い1項目は含みません')).toBeVisible();
  await expect(page.getByText('¥20,000', { exact: true }).first()).toBeVisible();
});

test('作業員のログインでは管理画面を使えない', async ({ page }) => {
  await login(page, '/?mode=admin', LOGIN.worker);
  await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: '現場管理' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SITE.bridge.name);
});
