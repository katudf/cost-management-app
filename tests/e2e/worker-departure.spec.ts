import type { Page } from '@playwright/test';
import { LOGIN, SITE, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

/** 日本時間の今日から days 日後 */
const dayAfter = (days: number) => new Date(Date.now() + (9 * 60 + days * 24 * 60) * 60000).toISOString().slice(0, 10);
const departures = () => rows(db.from('WorkerDailyDepartures').select('project_id, date, departure_time'));
const records = () => rows(db.from('TaskRecords').select('id'));
const hour = (page: Page) => page.getByLabel('会社出発時間（時）');
const minute = (page: Page) => page.getByLabel('会社出発時間（分）');
const undelivered = (page: Page) => page.getByRole('region', { name: '会社に届いていない日報' });
const drafts = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('cost-app-draft-queue') || '[]'));
const restore = async (page: Page) => {
  await undelivered(page).getByRole('button', { name: '開いて送る' }).click();
  await page.getByRole('button', { name: '復元する' }).click();
};
const send = async (page: Page) => {
  await submitButton(page).click();
  await expect(page.getByText(/日報を送信しました/)).toBeVisible();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
};

test.describe('会社出発時間（遠方の現場）', () => {
  test.beforeEach(async ({ page }) => {
    await rows(db.from('Projects').update({ travel_minutes: 60, actual_departure_time: '06:30' }).eq('id', SITE.bridge.id));
    await login(page, '/?mode=worker', LOGIN.worker);
    await openSite(page, SITE.bridge);
    await page.getByRole('button', { name: /^定時/ }).first().click();
  });

  test('入れて送ると残り、消して送ると消える。記録を消すと一緒に消える', async ({ page }) => {
    await page.getByRole('button', { name: '出発時間を入れる' }).click();
    await expect(hour(page)).toHaveValue('06');
    await expect(minute(page)).toHaveValue('30');
    await send(page);
    expect(await departures()).toEqual([{ project_id: SITE.bridge.id, date: dayAfter(0), departure_time: '06:30:00' }]);
    await send(page); // 続けて送っても競合にならない

    await page.reload();
    await expect(hour(page)).toHaveValue('06');
    await page.getByRole('button', { name: '会社出発時間を消す' }).click();
    await send(page);
    expect(await departures()).toEqual([]);

    await page.getByRole('button', { name: '出発時間を入れる' }).click();
    await send(page);
    expect(await departures()).toHaveLength(1);
    await page.getByRole('button', { name: `${SITE.bridge.name}の入力を削除` }).click();
    await page.getByRole('dialog', { name: '入力記録の削除' }).getByRole('button', { name: '削除する' }).click();
    await expect(page.getByText(/の入力記録を削除しました/)).toBeVisible();
    await expect(hour(page)).toHaveValue('');
    expect(await departures()).toEqual([]);

    await page.getByRole('button', { name: /^定時/ }).first().click(); // 消したあとも、そのまま入れ直して送れる
    await page.getByRole('button', { name: '出発時間を入れる' }).click();
    await send(page);
    expect(await departures()).toHaveLength(1);
  });

  test('下書きの復元で、出発時間も戻る（同じ日・別の日のどちらから開いても）', async ({ page }) => {
    await hour(page).selectOption('06');
    await minute(page).selectOption('15');
    await expect.poll(async () => (await drafts(page))[0]?.departureTime).toBe('06:15');

    await page.reload();
    await expect(hour(page)).toHaveValue('');
    await restore(page); // 同じ現場・同じ日のまま
    await expect(hour(page)).toHaveValue('06');
    await expect(minute(page)).toHaveValue('15');

    await page.reload();
    await expect(undelivered(page)).toBeVisible();
    await page.getByRole('button', { name: '前日に移動' }).click();
    await expect(hour(page)).toHaveValue('');
    await restore(page);
    await expect(page.getByLabel('作業日', { exact: true })).toHaveValue(dayAfter(0));
    await page.waitForLoadState('networkidle');
    await expect(hour(page)).toHaveValue('06');
    await expect(minute(page)).toHaveValue('15');
    await send(page);
    expect(await departures()).toEqual([{ project_id: SITE.bridge.id, date: dayAfter(0), departure_time: '06:15:00' }]);
  });
});

test('休憩設定を読み込めなかったときは、標準の休憩で送る前に確かめる', async ({ page }) => {
  await page.route('**/rest/v1/WorkerDailyBreakSettings*', (route) => route.abort());
  await login(page, '/?mode=worker', LOGIN.worker);
  await expect(page.getByText(/休憩設定を読み込めませんでした/)).toBeVisible();
  await openSite(page, SITE.bridge);
  await page.getByRole('button', { name: /^定時/ }).first().click();
  await submitButton(page).click();
  const dialog = page.getByRole('dialog', { name: '休憩設定を読み込めていません' });
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  expect(await records()).toEqual([]);

  await submitButton(page).click();
  await dialog.getByRole('button', { name: '標準の休憩で送信' }).click();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
  expect(await records()).toHaveLength(1);
  await submitButton(page).click(); // 一度保存できたら、もう聞かない
  await expect(page.getByText(/日報を送信しました/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test('下書きは「破棄」で消え、本人がログアウトしても消える', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  const type = () => page.getByRole('button', { name: /^午前/ }).first().click();
  await type();
  await expect.poll(async () => (await drafts(page)).length).toBe(1);
  await page.reload();
  await undelivered(page).getByRole('button', { name: '破棄' }).click();
  await page.getByRole('dialog', { name: '下書きの破棄' }).getByRole('button', { name: '破棄する' }).click();
  await expect(undelivered(page)).toHaveCount(0);
  expect(await drafts(page)).toEqual([]);

  await type();
  await expect.poll(async () => (await drafts(page)).length).toBe(1);
  await page.getByRole('button', { name: 'メニュー' }).click();
  await page.getByRole('menuitem', { name: 'ログアウト' }).click();
  const dialog = page.getByRole('dialog', { name: 'ログアウト' });
  await expect(dialog).toContainText('未送信の下書きが1件あります');
  await dialog.getByRole('button', { name: 'ログアウト' }).click();
  await expect(page.getByLabel('ログインID（またはメールアドレス）')).toBeVisible();
  await page.waitForTimeout(1500); // 予約済みの自動保存も書き戻さない
  expect(await drafts(page)).toEqual([]);
});
