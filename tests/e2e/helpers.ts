import { createClient } from '@supabase/supabase-js';
import { expect, test as base, type Page } from '@playwright/test';
import { getStackEnv } from './stackEnv';

const stack = getStackEnv();
const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

/** 初期データ（tests/e2e/stack/test-support.sql の e2e_reset）と同じ内容 */
export const PASSWORD = 'e2e-password';
export const LOGIN = { admin: 'e2e-admin', office: 'e2e-office', foreman: 'e2e-foreman', worker: 'e2e-worker', sysadmin: 'e2e-sysadmin' } as const;
export const SITE = { bridge: { id: 1, name: 'テスト橋梁塗替工事' }, warehouse: { id: 2, name: 'テスト倉庫外壁工事' } } as const;
export const WORKER_NAME = '作業 三郎';

/** DB を直接確かめる接続（権限の制限を受けない）。画面の操作の代わりには使わない */
export const db = createClient(stack.apiUrl, stack.serviceRoleKey, noSession);

/** その人の権限で API を直接呼ぶ接続（画面に出ないだけでなく、DB で拒否されることを確かめる） */
export const signInApi = async (loginId: string) => {
  const client = createClient(stack.apiUrl, stack.anonKey, noSession);
  const { error } = await client.auth.signInWithPassword({ email: `${loginId}@login.invalid`, password: PASSWORD });
  if (error) throw error;
  return client;
};

/** 失敗したら止めて、行を返す */
export const rows = async <T>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> => {
  const { data, error } = await query;
  if (error) throw new Error(JSON.stringify(error));
  return data as T;
};

/**
 * テストの前に DB を初期データへ戻し、手元の PC 以外への通信を止める。
 * 天気など外のサービスは使わない。本番の Supabase へ出ようとしたら、テストを失敗にする。
 */
export const test = base.extend<{ cleanStack: void }>({
  cleanStack: [async ({ context }, use) => {
    await rows(db.rpc('e2e_reset'));
    const leaked: string[] = [];
    await context.route((url) => !['localhost', '127.0.0.1'].includes(url.hostname) && url.protocol.startsWith('http'), (route) => {
      const { hostname } = new URL(route.request().url());
      if (hostname.endsWith('.supabase.co')) leaked.push(hostname);
      return route.abort();
    });
    await use();
    expect(leaked, '本番の Supabase へ通信しようとした').toEqual([]);
  }, { auto: true }],
});

export { expect };

export const login = async (page: Page, path: string, loginId: string) => {
  await page.goto(path);
  await page.getByLabel('ログインID（またはメールアドレス）').fill(loginId);
  await page.getByPlaceholder('••••••••').fill(PASSWORD);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
};

/** 作業員画面で現場を選び、作業項目が出るまで待つ */
export const openSite = async (page: Page, site: { id: number }) => {
  const select = page.getByRole('combobox').filter({ hasText: '現場を選ぶ' });
  await select.selectOption(String(site.id));
  await expect(page.getByRole('button', { name: /^定時/ }).first()).toBeVisible();
};

export const submitButton = (page: Page) => page.getByRole('button', { name: /実績を送信/ });
export const submitStatus = (page: Page) => page.getByTestId('submit-status');
