import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * E2E 用のローカル Supabase（scripts/e2e-stack.mjs）の接続先とキー。
 * 本番や開発用の .env は読まない。接続先が手元の PC でなければ、テストを始める前に止める。
 */
export interface StackEnv {
  apiUrl: string;
  anonKey: string;
  serviceRoleKey: string;
}

const CACHE_KEY = 'E2E_STACK_ENV';

const assertLocal = (env: StackEnv): StackEnv => {
  const { hostname } = new URL(env.apiUrl);
  if (!['127.0.0.1', 'localhost'].includes(hostname)) throw new Error(`E2E の接続先が手元の PC ではありません: ${hostname}`);
  return env;
};

export const getStackEnv = (): StackEnv => {
  if (process.env[CACHE_KEY]) return assertLocal(JSON.parse(process.env[CACHE_KEY] as string));
  let status: Record<string, string>;
  try {
    const out = execFileSync('npx', ['supabase', 'status', '-o', 'json', '--workdir', resolve('tests/e2e/stack')], {
      encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'ignore'],
    });
    status = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } catch {
    throw new Error('E2E 用の Supabase が動いていません。Docker を起動し、npm run e2e:start を実行してください（docs/e2e.md）');
  }
  const env = assertLocal({ apiUrl: status.API_URL, anonKey: status.ANON_KEY, serviceRoleKey: status.SERVICE_ROLE_KEY });
  // Playwright のワーカーにも同じ値を渡す
  process.env[CACHE_KEY] = JSON.stringify(env);
  return env;
};
