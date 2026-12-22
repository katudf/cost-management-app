import { LOGIN, SITE, WORKER_NAME, db, expect, login, openSite, rows, signInApi, submitButton, submitStatus, test } from './helpers';

const reports = () => rows(db.from('TaskRecords')
  .select('project_id, worker_name, hours, start_time, end_time, date').order('id'));

test.describe('作業員の日報', () => {
  test('定時で送信すると DB に入り、開き直しても送信済みのまま', async ({ page }) => {
    await login(page, '/?mode=worker', LOGIN.worker);
    await openSite(page, SITE.bridge);
    await page.getByRole('button', { name: /^定時/ }).first().click();
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');
    await submitButton(page).click();
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');

    const saved = await reports();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ project_id: SITE.bridge.id, worker_name: WORKER_NAME, hours: 7.5, start_time: '08:00:00' });

    await page.reload();
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
    // 同じ内容をもう一度送っても増えない
    await submitButton(page).click();
    await expect(page.getByText(/日報を送信しました/)).toBeVisible();
    expect(await reports()).toHaveLength(1);
  });

  test('電波が無いときは下書きに残り、戻ってから送ると 1 件だけ入る', async ({ page, context }) => {
    await login(page, '/?mode=worker', LOGIN.worker);
    await openSite(page, SITE.bridge);
    await page.getByRole('button', { name: /^午前/ }).first().click();

    await context.setOffline(true);
    await submitButton(page).click();
    await expect(page.getByText('未送信の下書きとして保存しました', { exact: false })).toBeVisible();
    const undelivered = page.getByRole('region', { name: '会社に届いていない日報' });
    await expect(undelivered).toContainText('会社に届いていない日報 1件');
    expect(await reports()).toHaveLength(0);

    // 画面を閉じて開き直しても、下書きは残っている
    await context.setOffline(false);
    await page.reload();
    await expect(undelivered).toContainText(SITE.bridge.name);
    await undelivered.getByRole('button', { name: '開いて送る' }).click();
    await page.getByRole('button', { name: '復元する' }).click();
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'unsent');
    await submitButton(page).click();
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
    await expect(undelivered).toBeHidden();

    const saved = await reports();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ start_time: '08:00:00', end_time: '12:00:00' });
  });

  test('保存できたのに応答だけ届かなかったとき、送り直しても二重に入らない', async ({ page }) => {
    await login(page, '/?mode=worker', LOGIN.worker);
    await openSite(page, SITE.bridge);
    await page.getByRole('button', { name: /^午前/ }).first().click();

    // DB には届かせて、応答だけを捨てる
    await page.route('**/rest/v1/rpc/save_daily_report', async (route) => {
      await route.fetch();
      await route.abort('connectionreset');
    }, { times: 1 });
    await submitButton(page).click();
    await expect(page.getByText('未送信の下書きとして保存しました', { exact: false })).toBeVisible();
    expect(await reports()).toHaveLength(1);

    await submitButton(page).click();
    await expect(submitStatus(page)).toHaveAttribute('data-status', 'sent');
    expect(await reports()).toHaveLength(1);
  });
});

test.describe('金額は管理者と事務だけ', () => {
  test('職長の画面に金額が出ず、API からも読めない', async ({ page }) => {
    await login(page, '/?mode=worker', LOGIN.foreman);
    await openSite(page, SITE.bridge);
    await expect(page.getByText('職長ダッシュボード')).toBeVisible();
    await expect(page.getByText('残り人工')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('¥');

    for (const id of [LOGIN.foreman, LOGIN.worker]) {
      const api = await signInApi(id);
      expect(await rows(api.from('Projects').select('contract_amount'))).toEqual([]);
      expect(await rows(api.from('ProjectTasks').select('estimated_amount'))).toEqual([]);
      expect(await rows(api.from('cost_settings').select('hourly_wage'))).toEqual([]);
      expect((await api.from('system_settings').select('hourly_wage')).error).not.toBeNull();
      expect((await api.rpc('get_project_cost_summaries', { p_project_ids: [1] })).error?.code).toBe('42501');
      // 日報に要る作業項目は、金額の無いビューから読める
      expect(await rows(api.from('project_tasks_directory').select('name'))).toHaveLength(3);
    }
    const office = await signInApi(LOGIN.office);
    expect(await rows(office.from('Projects').select('contract_amount').eq('id', 1))).toEqual([{ contract_amount: 2000000 }]);
    expect(await rows(office.from('cost_settings').select('hourly_wage'))).toEqual([{ hourly_wage: 4000 }]);
  });
});
