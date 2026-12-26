import { defineConfig, devices } from '@playwright/test';
import { getStackEnv } from './tests/e2e/stackEnv';

// ログイン付きの E2E（docs/e2e.md）。手元の Supabase（npm run e2e:start）につないだ開発サーバーを、
// ふだんの 5173 番とは別のポートで立てる。既にあるサーバーは使わない（本番につながっているかもしれないため）。
const PORT = 5183;
const stack = getStackEnv();

export default defineConfig({
  testDir: './tests/e2e',
  // テストは 1 つの DB を共有し、始める前に初期データへ戻すので、並べずに 1 本ずつ流す
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    actionTimeout: 10_000,
    baseURL: `http://localhost:${PORT}`,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    // 端末に残った古い画面でテストしないよう、Service Worker は止める
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: 'chrome' }, // システムの Chrome を利用
    },
  ],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
    // 環境変数は .env より優先されるので、.env に本番の接続先があっても使われない
    env: { VITE_SUPABASE_URL: stack.apiUrl, VITE_SUPABASE_ANON_KEY: stack.anonKey, VITE_LOG_CLIENT_ERRORS: '1' },
  },
});
