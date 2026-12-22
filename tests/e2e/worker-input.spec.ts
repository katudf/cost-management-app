import type { Page } from '@playwright/test';
import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, submitButton, submitStatus, test } from './helpers';

/** 日本時間の今日から days 日後 */
const dayAfter = (days: number) => new Date(Date.now() + (9 * 60 + days * 24 * 60) * 60000).toISOString().slice(0, 10);
const records = () => rows(db.from('TaskRecords').select('project_id, project_task_id, date, start_time, end_time, hours, note').order('project_id').order('start_time'));
const preset = (page: Page, name: RegExp, nth = 0) => page.getByRole('button', { name }).nth(nth);
const siteSelect = (page: Page) => page.getByRole('combobox').filter({ hasText: '現場を選ぶ' });
const dateInput = (page: Page) => page.getByLabel('作業日', { exact: true });
const startHour = (page: Page) => page.getByLabel('開始時刻（時）').first();
const unsent = (page: Page) => page.locator('[data-testid="submit-status"][data-status="unsent"]');
const undelivered = (page: Page) => page.getByRole('region', { name: '会社に届いていない日報' });
const drafts = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('cost-app-draft-queue') || '[]'));
const setBreak = async (page: Page, label: string) => {
  const panel = page.getByRole('region', { name: '休憩設定' });
  const toggle = panel.getByRole('button', { name: /^休憩設定/ });
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await panel.getByRole('button', { name: label }).click();
};
const send = async (page: Page) => {
  await submitButton(page).click();
  await expect(page.getByText(/日報を送信しました/)).toBeVisible();
  await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
};

test('別の現場・別の日を開いているときに下書きを復元しても、入力・休憩・理由が残る', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^定時/).click();
  await page.getByLabel('終了時刻（時）').first().selectOption('19');
  await page.getByPlaceholder('メモ（任意）').first().fill('足場の横');
  await page.getByPlaceholder(/天候による作業遅れ/).fill('雨の遅れ');
  await setBreak(page, '昼休憩を取得なしに設定');
  await expect.poll(async () => (await drafts(page))[0]?.breakDurations?.[1]).toBe(0); // 自動保存を待つ

  await page.reload();
  await expect(undelivered(page)).toContainText('自動保存した、送信前の入力');
  await expect(startHour(page)).toHaveValue(''); // 開き直した直後の入力欄は、DB の内容のまま
  // 別の日の別の現場へ移ってから復元する
  await page.getByRole('button', { name: '前日に移動' }).click();
  await openSite(page, SITE.warehouse);
  await undelivered(page).getByRole('button', { name: '開いて送る' }).click();
  await page.getByRole('button', { name: '復元する' }).click();

  await expect(dateInput(page)).toHaveValue(dayAfter(0));
  await expect(siteSelect(page)).toHaveValue(String(SITE.bridge.id));
  await page.waitForLoadState('networkidle'); // 切り替えに伴う読み込みが終わっても、上書きされない
  await expect(startHour(page)).toHaveValue('08');
  await expect(page.getByPlaceholder('メモ（任意）').first()).toHaveValue('足場の横');
  await expect(page.getByPlaceholder(/天候による作業遅れ/)).toHaveValue('雨の遅れ');
  await expect(page.getByRole('region', { name: '休憩設定' })).toContainText('変更あり');
  await expect(unsent(page)).toHaveCount(1);

  await send(page);
  expect(await records()).toMatchObject([{ project_id: SITE.bridge.id, date: dayAfter(0), start_time: '08:00:00', note: '足場の横' }]);
  expect(await rows(db.from('OvertimeApprovals').select('reason').single())).toEqual({ reason: '雨の遅れ' });
  const saved = await rows(db.from('WorkerDailyBreakSettings').select('break_durations').eq('date', dayAfter(0)).single());
  expect(saved.break_durations[1]).toBe(0);
  expect(await drafts(page)).toEqual([]);
});

test('未送信のまま日付や現場を変えるときは確認し、破棄したら下書きも残らない', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^午前/).click();

  await page.getByRole('button', { name: '前日に移動' }).click();
  const moveDialog = page.getByRole('dialog', { name: '別の日に移動' });
  await moveDialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(dateInput(page)).toHaveValue(dayAfter(0));
  await expect(startHour(page)).toHaveValue('08');
  await expect.poll(async () => (await drafts(page)).length).toBe(1);

  await page.getByRole('button', { name: '前日に移動' }).click();
  await moveDialog.getByRole('button', { name: '破棄して移動' }).click();
  await expect(dateInput(page)).toHaveValue(dayAfter(-1));
  await expect(startHour(page)).toHaveValue('');
  await expect(unsent(page)).toHaveCount(0);

  // 現場の切り替えも同じ
  await preset(page, /^午前/).click();
  await siteSelect(page).selectOption(String(SITE.warehouse.id));
  await page.getByRole('dialog', { name: '現場の切り替え' }).getByRole('button', { name: '破棄して切替' }).click();
  await expect(page.getByRole('heading', { name: /外壁洗浄/ }).or(page.getByRole('button', { name: /^外壁洗浄/ }))).toBeVisible();
  await expect(startHour(page)).toHaveValue('');
  await page.waitForTimeout(1500); // 予約済みの自動保存が、捨てた入力を書き戻さない
  expect(await drafts(page)).toEqual([]);
  expect(await records()).toEqual([]);
});

test('入力済みの現場を × で消すと、入力欄も下書きも空になり、よみがえらない', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^午前/).click();
  await send(page);
  await page.getByPlaceholder('メモ（任意）').first().fill('消す前の書きかけ');
  await page.getByRole('button', { name: `${SITE.bridge.name}の入力を削除` }).click();
  await page.getByRole('dialog', { name: '入力記録の削除' }).getByRole('button', { name: '削除する' }).click();
  await expect(page.getByText(/の入力記録を削除しました/)).toBeVisible();
  await expect(startHour(page)).toHaveValue('');
  await expect(page.getByTestId('submit-status')).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(await drafts(page)).toEqual([]);
  expect(await records()).toEqual([]);

  await preset(page, /^午後/).click(); // そのまま入れ直せる
  await send(page);
  expect(await records()).toMatchObject([{ start_time: '13:00:00' }]);
});

test('休憩を変えて送ると、同じ日のほかの現場の時間も計算し直す', async ({ page }) => {
  await rows(db.from('TaskRecords').insert({
    project_id: SITE.warehouse.id, project_task_id: 3, worker_name: WORKER_NAME, date: dayAfter(0), start_time: '13:00', end_time: '17:00', hours: 3.75,
  }));
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^午前/).click();
  await setBreak(page, '15時休憩を取得なしに設定');
  await send(page);
  const saved = await records();
  expect(saved).toHaveLength(2);
  expect(saved[1]).toMatchObject({ project_id: SITE.warehouse.id, start_time: '13:00:00', hours: 4 });

  await page.reload(); // 変えた休憩は、開き直しても残る
  await expect(page.getByRole('region', { name: '休憩設定' })).toContainText('変更あり');
});

test('時間帯を足して 2 件送り、1 件を消して送り直す', async ({ page }) => {
  await login(page, '/?mode=worker', LOGIN.worker);
  await openSite(page, SITE.bridge);
  await preset(page, /^午前/).click();
  await page.getByRole('button', { name: '時間帯を追加' }).first().click();
  await preset(page, /^午後/).click(); // 空いている時間帯に入る
  await send(page);
  expect((await records()).map((r) => r.start_time)).toEqual(['08:00:00', '13:00:00']);

  await page.getByRole('button', { name: 'この時間帯を削除' }).first().click();
  await expect(unsent(page)).toHaveCount(1);
  await send(page);
  expect((await records()).map((r) => r.start_time)).toEqual(['13:00:00']);

  // 日をまたぐ時刻を入れると「翌日」が自動で付く
  await startHour(page).selectOption('22');
  await page.getByLabel('終了時刻（時）').first().selectOption('02');
  await expect(page.getByRole('checkbox', { name: '翌日' }).first()).toBeChecked();
});

test('職長が協力業者と作業項目を足し、続けて送っても増えない', async ({ page }) => {
  const subs = () => rows(db.from('SubcontractorRecords').select('company_name, worker_count'));
  await login(page, '/?mode=worker', LOGIN.foreman);
  await openSite(page, SITE.bridge);
  await page.getByRole('button', { name: '+ 追加' }).click();
  await page.getByPlaceholder('会社名').fill('テスト塗装協力');
  await page.getByRole('spinbutton').last().fill('2');
  await send(page);
  await page.getByRole('spinbutton').last().fill('3');
  await send(page);
  expect(await subs()).toEqual([{ company_name: 'テスト塗装協力', worker_count: 3 }]);

  await page.getByRole('button', { name: '協力業者を削除' }).click();
  await send(page);
  expect(await subs()).toEqual([]);

  await page.getByRole('button', { name: '新しい作業項目を追加' }).click();
  const dialog = page.getByRole('dialog', { name: '作業項目の追加' });
  await dialog.getByRole('textbox').fill('養生');
  await dialog.getByRole('button', { name: '追加する' }).click();
  await expect(page.getByRole('button', { name: /^養生：/ })).toBeVisible();
  await preset(page, /^午前/, 2).click();
  await send(page);
  const task = await rows(db.from('ProjectTasks').select('id').eq('name', '養生').single());
  expect(await records()).toMatchObject([{ project_task_id: task.id, start_time: '08:00:00' }]);
});
