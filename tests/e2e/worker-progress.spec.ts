import { LOGIN, SITE, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

// いちばん狭いスマホで、ボタンが収まり、押せることを見る
test.use({ viewport: { width: 320, height: 640 } });

const progress = async () => (await rows(db.from('ProjectTasks').select('name, progress_percentage').eq('projectId', SITE.bridge.id).order('order')))
  .map((t) => Number(t.progress_percentage ?? 0));

test('職長が進捗を段階で選び、5% ずつ直して送る', async ({ page }) => {
  const before = await progress();
  await login(page, '/?mode=worker', LOGIN.foreman);
  await openSite(page, SITE.bridge);
  const input = page.getByRole('group', { name: /の進捗率$/ }).first();
  await expect(input.getByRole('status')).toHaveText(`${before[0]}%`);

  const half = input.getByRole('button', { name: /半分/ });
  await half.click();
  await expect(half).toHaveAttribute('aria-pressed', 'true');
  await input.getByRole('button', { name: /5%上げる/ }).click();
  await expect(input.getByRole('status')).toHaveText('55%');
  await expect(half).toHaveAttribute('aria-pressed', 'false');
  await expect(input.getByText(`未送信（前回 ${before[0]}%）`)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '横にはみ出している').toBe(true);
  for (const button of await input.getByRole('button').all()) {
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth), '文字がボタンからはみ出している').toBe(true);
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(button).toHaveCSS('touch-action', 'manipulation'); // 連打で iPhone の画面が拡大されないように
  }

  await submitButton(page).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
  await expect(input.getByText(/未送信/)).toHaveCount(0);
  expect(await progress()).toEqual([55, ...before.slice(1)]); // 触っていない項目は変えない

  await input.getByRole('button', { name: /完了/ }).click();
  await expect(input.getByRole('button', { name: /5%上げる/ })).toBeDisabled();
});

test('職長でない作業員には進捗の入力を出さない', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await expect(page.getByRole('group', { name: /の進捗率$/ })).toHaveCount(0);
});
