import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

// 現場で使うスマホの幅。いちばん狭い端末でも名前が切れないことを見る
test.use({ viewport: { width: 320, height: 640 } });

test('狭いスマホでも名前が切れず、メニューから使える', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  const name = page.getByRole('banner').getByText(WORKER_NAME, { exact: true });
  await expect(name).toBeVisible();
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), '名前が「…」で切れている').toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '横にはみ出している').toBe(true);

  const menuButton = page.getByRole('button', { name: 'メニュー' });
  await menuButton.click();
  const menu = page.getByRole('menu', { name: 'メニュー' });
  await expect(menu.getByRole('menuitem')).toHaveText([/日報を表示・印刷/, /日報をPDFで保存/, /パスワード変更/, /ログアウト/]);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await expect(menu).toBeInViewport({ ratio: 1 });
  // 日付の欄などが上に重なって押せなくなっていないか（押すふりだけをする）
  for (const item of await menu.getByRole('menuitem').all()) await item.click({ trial: true });

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();

  await menuButton.click();
  await page.getByTestId('menu-backdrop').click({ position: { x: 10, y: 400 } }); // 外側を押すと閉じる
  await expect(menu).toBeHidden();

  await menuButton.click();
  await menu.getByRole('menuitem', { name: 'ログアウト' }).click();
  await page.getByRole('dialog', { name: 'ログアウト' }).getByRole('button', { name: 'ログアウト' }).click();
  await expect(page.getByLabel('ログインID（またはメールアドレス）')).toBeVisible();
});

test('メニューを使う操作で、書きかけの日報が送信されない', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await page.getByRole('button', { name: /^定時/ }).first().click();
  const menuButton = page.getByRole('button', { name: 'メニュー' });
  const menu = page.getByRole('menu', { name: 'メニュー' });
  const expectNotSent = async () => {
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');
    expect(await rows(db.from('TaskRecords').select('id'))).toEqual([]);
  };

  // 閉じるつもりで「実績を送信」の上を押しても、閉じるだけ
  await menuButton.click();
  const box = (await submitButton(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(menu).toBeHidden();
  await expectNotSent();

  // メニューのボタンをもう一度押しても閉じる
  await menuButton.click();
  await expect(menu).toBeVisible();
  const toggle = (await menuButton.boundingBox())!;
  await page.mouse.click(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2);
  await expect(menu).toBeHidden();

  // 横向きの低い画面でも、全部の項目が送信欄の上に出て押せる
  for (const height of [360, 260]) {
    await page.setViewportSize({ width: 640, height });
    await menuButton.click();
    for (const item of await menu.getByRole('menuitem').all()) await item.click({ trial: true });
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }
  await expectNotSent();
});

test('前回の作業をコピーして送る', async ({ page }) => {
  await rows(db.from('TaskRecords').insert({
    project_id: SITE.bridge.id, project_task_id: 1, worker_name: WORKER_NAME, date: '2026-12-01',
    start_time: '08:00', end_time: '12:00', hours: 4,
  }));
  await login(page, '/?mode=worker', LOGIN.worker);
  const copy = page.getByRole('button', { name: 'この現場の前回の作業をコピー' });
  await expect(copy).toHaveCount(0); // 現場を選ぶまでは出さない
  await openSite(page, SITE.bridge);
  await copy.click();
  await page.getByRole('button', { name: 'コピーする' }).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');
  await submitButton(page).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
  const saved = await rows(db.from('TaskRecords').select('start_time, end_time').neq('date', '2026-12-01'));
  expect(saved).toEqual([{ start_time: '08:00:00', end_time: '12:00:00' }]);
});
