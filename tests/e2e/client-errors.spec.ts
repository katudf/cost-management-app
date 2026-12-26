import { LOGIN, db, expect, login, rows, signInApi, test } from './helpers';

const logged = () => rows(db.from('client_errors').select('*').order('id'));

test('保存の失敗は日本語で見せ、システム管理者だけが後から記録を見られる', async ({ page, browser }) => {
  // DB が英語のエラーを返したことにする
  await page.route('**/rest/v1/system_settings*', (route) => (route.request().method() === 'PATCH'
    ? route.fulfill({ status: 403, json: { code: '42501', message: 'permission denied for table system_settings' } })
    : route.fallback()));
  await login(page, '/?mode=admin&tab=settings&sub=company', LOGIN.admin);
  await expect(page.getByRole('button', { name: 'パスワード変更履歴' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'エラーの記録' })).toHaveCount(0); // 業務管理者には出ない
  await page.getByPlaceholder('例: 株式会社○○建設').fill('新しい会社名');
  await page.getByRole('button', { name: '自社情報を保存' }).click();
  const toast = page.getByRole('alert');
  await expect(toast).toContainText('この操作をする権限がありません');
  await expect(toast).not.toContainText('permission');
  await expect.poll(async () => (await logged()).length, { timeout: 15_000 }).toBe(1);
  expect((await logged())[0]).toMatchObject({ kind: 'handled', screen: 'admin', code: '42501', user_name: '管理 一郎', occurrences: 1 });

  const admin = await (await browser.newContext()).newPage();
  await login(admin, '/?mode=admin&tab=settings', LOGIN.sysadmin);
  await admin.getByRole('button', { name: 'エラーの記録' }).click();
  const entry = admin.getByRole('button', { name: /管理 一郎.*permission denied/ });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(admin.getByText(/番号: 42501/)).toBeVisible();
  await admin.context().close();
});

test('受け止めていないエラーも記録し、電波が無い間の分はつながってから送る', async ({ page, context }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await expect(page.getByRole('combobox').filter({ hasText: '現場を選ぶ' })).toBeVisible();
  await context.setOffline(true);
  await page.evaluate(() => {
    setTimeout(() => { throw new Error('boom taro@example.com'); }, 0);
    setTimeout(() => { throw new TypeError('Failed to fetch'); }, 0); // 電波の失敗は残さない
  });
  await page.waitForTimeout(4_000);
  expect(await logged()).toEqual([]);
  await context.setOffline(false);
  await expect.poll(async () => (await logged()).length, { timeout: 15_000 }).toBe(1);
  expect((await logged())[0]).toMatchObject({ kind: 'unhandled', screen: 'worker', user_name: '作業 三郎', message: 'boom [メール]' });
});

test('送っている途中で画面を読み直しても、記録は失われない', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await expect(page.getByRole('combobox').filter({ hasText: '現場を選ぶ' })).toBeVisible();
  let hung = false;
  await page.route('**/rest/v1/rpc/log_client_errors', (route) => {
    if (hung) return route.fallback();
    hung = true; // 1 回目は応答を返さない
    return undefined;
  });
  await page.evaluate(() => { setTimeout(() => { throw new Error('reload me'); }, 0); });
  await expect.poll(() => hung, { timeout: 15_000 }).toBe(true);
  await page.reload();
  await expect.poll(async () => (await logged()).map((r) => r.message), { timeout: 15_000 }).toEqual(['reload me']);
});

test('記録は、自分の分を書けるだけで、読む・直す・消すことはできない', async () => {
  const worker = await signInApi(LOGIN.worker);
  const item = { kind: 'crash', screen: 'worker', message: 'x', at: '2020-01-01T00:00:00Z', n: 2 };
  expect(await rows(worker.rpc('log_client_errors', { p_errors: [item, item, { message: '' }, 'x'] }))).toBe(2);
  const [row] = await logged();
  expect(row).toMatchObject({ user_name: '作業 三郎', occurrences: 4 });
  expect(Date.now() - new Date(row.first_at).getTime()).toBeLessThan(8 * 86400_000); // ずれた時計は直近に収める
  expect(await rows(worker.from('client_errors').select('id'))).toEqual([]);
  expect((await worker.from('client_errors').insert({ message: 'y' })).error?.code).toBe('42501');
  expect((await worker.from('client_errors').delete().eq('id', row.id)).error?.code).toBe('42501');

  // 持ち主の分からない分に回しても、1 日の上限は超えない
  for (let i = 0; i < 12; i += 1) {
    const many = Array.from({ length: 20 }, (_, k) => ({ message: `m${i}-${k}`, other_user: true }));
    await rows(worker.rpc('log_client_errors', { p_errors: many }));
  }
  // ほかの人の記録は止まらない
  const foreman = await signInApi(LOGIN.foreman);
  expect(await rows(foreman.rpc('log_client_errors', { p_errors: [{ message: 'z' }] }))).toBe(1);
  const all = (await logged()).filter((r) => r.message !== 'z');
  expect(all.length).toBe(200);
  // 時刻が無ければ、受け取った時刻にする
  expect(Date.now() - new Date(all[1].last_at).getTime()).toBeLessThan(10 * 60_000);
});
