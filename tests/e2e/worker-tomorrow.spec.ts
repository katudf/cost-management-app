import { LOGIN, SITE, db, expect, login, rows, test } from './helpers';

test.use({ viewport: { width: 320, height: 640 } });

const FOREMAN_ID = 1;
const WORKER_ID = 2;
/** 日本時間の今日から days 日後 */
const dayAfter = (days: number) => new Date(Date.now() + (9 * 60 + days * 24 * 60) * 60000).toISOString().slice(0, 10);
const label = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（`;

test('明日の現場が出て、配置表の変更と電波の有無に合わせて変わる', async ({ page, context }) => {
  await rows(db.from('Projects').update({ actual_departure_time: '06:30' }).eq('id', SITE.bridge.id));
  await rows(db.from('Assignments').insert([
    { workerId: WORKER_ID, date: dayAfter(1), projectId: SITE.bridge.id },
    { workerId: FOREMAN_ID, date: dayAfter(1), projectId: SITE.bridge.id },
  ]));
  await login(page, '/?mode=worker', LOGIN.worker);
  const card = page.getByRole('region', { name: '明日の現場' });
  await expect(card).toContainText(label(dayAfter(1)));
  await expect(card).toContainText(SITE.bridge.name);
  await expect(card).toContainText('会社出発 06:30');
  await expect(card).toContainText('一緒の人: 職長 次郎');
  await expect(card).not.toContainText('次の現場');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '横にはみ出している').toBe(true);

  const comeBack = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  // 画面を開いたままの間に事務が出発時刻と現場名を変えても、画面に戻ると新しい内容になる
  await rows(db.from('Projects').update({ actual_departure_time: '05:45', name: 'テスト橋梁（名前を変更）' }).eq('id', SITE.bridge.id));
  await comeBack();
  await expect(card).toContainText('会社出発 05:45');
  await expect(card).toContainText('テスト橋梁（名前を変更）');

  // 配置を変えたときも同じ
  await rows(db.from('Assignments').delete().eq('workerId', WORKER_ID));
  await rows(db.from('Assignments').insert([
    { workerId: WORKER_ID, date: dayAfter(1), title: '休み' },
    { workerId: WORKER_ID, date: dayAfter(3), projectId: SITE.warehouse.id },
  ]));
  await comeBack();
  await expect(card).toContainText('休み');
  await expect(card).toContainText(`次の現場 ${label(dayAfter(3))}`);
  await expect(card).toContainText(SITE.warehouse.name);
  await expect(card).not.toContainText('テスト橋梁');

  await context.setOffline(true);
  await comeBack();
  await expect(card).toContainText('前に読み込んだ内容です');
  await expect(card).toContainText(SITE.warehouse.name);
  await context.setOffline(false);
  await expect(card).not.toContainText('前に読み込んだ内容です');

  await card.getByRole('button', { name: '配置表を見る' }).click();
  await expect(page.getByRole('button', { name: '日報入力に戻る' })).toBeVisible();
});

test('配置が無い日はそう知らせ、代理入力中は出さない', async ({ page, browser }) => {
  await rows(db.from('CompanyHolidays').insert({ date: dayAfter(1), description: '会議' }));
  await login(page, '/?mode=worker', LOGIN.worker);
  const card = page.getByRole('region', { name: '明日の現場' });
  await expect(card).toContainText('会社の行事: 会議');

  const office = await browser.newPage();
  await login(office, '/?mode=worker', LOGIN.office);
  await expect(office.getByText('代理入力中：')).toBeVisible();
  await expect(office.getByRole('region', { name: '明日の現場' })).toHaveCount(0);
  await office.close();
});
