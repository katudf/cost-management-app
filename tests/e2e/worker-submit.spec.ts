import type { Page } from '@playwright/test';
import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

/** 日本時間の今日から days 日後 */
const dayAfter = (days: number) => new Date(Date.now() + (9 * 60 + days * 24 * 60) * 60000).toISOString().slice(0, 10);
const records = () => rows(db.from('TaskRecords').select('project_id, date, start_time, end_time').order('date').order('start_time'));
const add = (over: object = {}) => rows(db.from('TaskRecords').insert({
  project_id: SITE.bridge.id, project_task_id: 1, worker_name: WORKER_NAME, date: dayAfter(0), start_time: '08:00', end_time: '12:00', hours: 3.75, ...over,
}));
const start = (page: Page) => page.getByLabel('開始時刻（時）').first();
const end = (page: Page) => page.getByLabel('終了時刻（時）').first();
const preset = (page: Page, name: RegExp) => page.getByRole('button', { name }).first();
const copyButton = (page: Page) => page.getByRole('button', { name: 'この現場の前回の作業をコピー' });
const send = async (page: Page) => {
  await submitButton(page).click();
  await expect(page.getByText(/日報を送信しました/)).toBeVisible();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
};

test('開いている間に管理者が直した日報は、上書きせずに知らせる', async ({ page }) => {
  await add();
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await expect(end(page)).toHaveValue('12');
  await rows(db.from('TaskRecords').update({ end_time: '11:00', updated_at: new Date(Date.now() + 1000).toISOString() }).eq('worker_name', WORKER_NAME));

  await end(page).selectOption('10');
  await submitButton(page).click();
  await expect(page.getByText(/日付か現場を選び直すと、最新の内容を読み込みます/)).toBeVisible();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');
  await expect(end(page)).toHaveValue('10'); // 入力は残す
  expect(await records()).toMatchObject([{ end_time: '11:00:00' }]);
});

test('片方だけの時刻や、ほかの現場と重なる時間は送らない', async ({ page }) => {
  await add({ project_id: SITE.warehouse.id, project_task_id: 3 });
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await start(page).selectOption('13');
  await submitButton(page).click();
  await expect(page.getByText('「下地処理」の作業時間が片方しか入力されていません。')).toBeVisible();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');

  await preset(page, /^午前/).click();
  await expect(page.getByText('作業時間の重複があります')).toBeVisible();
  await submitButton(page).click();
  await expect(page.getByText(/時間の重複または不整合の警告が出ています/)).toBeVisible();
  expect(await records()).toHaveLength(1);

  await preset(page, /^午後/).click();
  await expect(page.getByText('作業時間の重複があります')).toHaveCount(0);
  await send(page);
  expect(await records()).toHaveLength(2);
});

test('承認済みの残業を変えて送ると、承認待ちに戻ったことを知らせる', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^定時/).click();
  await end(page).selectOption('19');
  await send(page);
  const { requested_hours: hours } = await rows(db.from('OvertimeApprovals').select('requested_hours').single());
  await rows(db.from('OvertimeApprovals').update({ status: 'approved', approved_hours: hours, approved_by: '職長 次郎' }).eq('worker_name', WORKER_NAME));

  await page.reload();
  await expect(end(page)).toHaveValue('19');
  await page.waitForLoadState('networkidle');
  await end(page).selectOption('20');
  await submitButton(page).click();
  await expect(page.getByText(/承認済みの時間外が変わったため/)).toBeVisible();
  expect(await rows(db.from('OvertimeApprovals').select('status').single())).toEqual({ status: 'pending' });
});

test('前回の作業のコピーは、この日の送信済みの時間を置き換える', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await copyButton(page).click();
  await expect(page.getByText(/これより前の入力データが見つかりませんでした/)).toBeVisible();

  await add();
  await add({ date: dayAfter(-3), start_time: '13:00', end_time: '17:00' });
  await add({ date: dayAfter(-9), start_time: '09:00', end_time: '10:00' });
  await page.reload();
  await expect(start(page)).toHaveValue('08');
  await copyButton(page).click();
  const dialog = page.getByRole('dialog', { name: '前回の作業をコピー' });
  await expect(dialog).toContainText(dayAfter(-3)); // いちばん近い日からコピーする
  await dialog.getByRole('button', { name: 'コピーする' }).click();
  await expect(start(page)).toHaveValue('13');
  await send(page);
  expect((await records()).filter((r) => r.date === dayAfter(0))).toMatchObject([{ start_time: '13:00:00', end_time: '17:00:00' }]);
});

test('日報を読み込めなかったら、前の現場の入力を残さず送信もさせない', async ({ page }) => {
  await add();
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await expect(start(page)).toHaveValue('08');
  await page.route('**/rest/v1/project_tasks_directory*', (route) => route.abort());
  await page.getByRole('combobox').filter({ hasText: '現場を選ぶ' }).selectOption(String(SITE.warehouse.id));
  await expect(page.getByText(/この現場の日報を読み込めませんでした/)).toBeVisible();
  await expect(start(page)).toHaveCount(0);
  await expect(submitButton(page)).toHaveCount(0);

  await page.unroute('**/rest/v1/project_tasks_directory*');
  await openSite(page, SITE.bridge); // 選び直せば元に戻る
  await expect(start(page)).toHaveValue('08');
});

test('送信中は、日付・現場を変えたり二重に送ったりできない', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^午前/).click();
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/rest/v1/rpc/save_daily_report', async (route) => { await held; await route.continue(); });
  await submitButton(page).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'saving');
  await expect(page.getByRole('button', { name: /送信中…/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: '前日に移動' })).toBeDisabled();
  await expect(page.getByLabel('作業日', { exact: true })).toBeDisabled();
  await expect(copyButton(page)).toBeDisabled();
  release();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
  await expect(page.getByRole('button', { name: '前日に移動' })).toBeEnabled();
  expect(await records()).toHaveLength(1);
});

test('社内業務の現場は、作業項目が無ければ自動で作る', async ({ page }) => {
  const site = await rows(db.from('Projects').insert({ name: '【会社】社内業務・雑務', status: '施工中', order: 3, customerId: 1 }).select('id').single());
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, site);
  await expect(page.getByRole('button', { name: /^社内業務・雑務：/ })).toBeVisible();
  await preset(page, /^午前/).click();
  await send(page);
  expect(await rows(db.from('ProjectTasks').select('name').eq('projectId', site.id))).toEqual([{ name: '社内業務・雑務' }]);
  expect(await records()).toMatchObject([{ project_id: site.id }]);
});
