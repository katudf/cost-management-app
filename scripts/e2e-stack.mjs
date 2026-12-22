#!/usr/bin/env node
/**
 * E2E テスト専用のローカル Supabase を動かす（docs/e2e.md）。Docker が要る。
 *   node scripts/e2e-stack.mjs start   起動（動いていれば何もしない）
 *   node scripts/e2e-stack.mjs reset   DB を作り直す（マイグレーションを変えたとき）
 *   node scripts/e2e-stack.mjs stop    停止し、テスト用の DB も消す
 *   node scripts/e2e-stack.mjs baseline <番号>   土台を本番の構造から書き出し直す（<番号> は本番に適用済みの最後のマイグレーション）
 *
 * tests/e2e/stack/baseline.sql（本番の構造）に、それより新しい・まだ本番に当てていないマイグレーションを重ねる。
 * 本番につなぐのは baseline だけ（構造を読むだけ）。ほかは本番に link していない別の作業フォルダで動く。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STACK = join(ROOT, 'tests', 'e2e', 'stack');
const TARGET = join(STACK, 'supabase', 'migrations');
const SOURCE = join(ROOT, 'supabase', 'migrations');

// baseline より番号が古いが、書き出した時点で本番に当てていなかったもの（書き出し直したら見直す）
const NOT_IN_BASELINE = ['20261226010000'];

// DB・ログイン・API（kong / rest）だけを使う
const EXCLUDED = ['edge-runtime', 'imgproxy', 'inbucket', 'meta', 'realtime', 'storage', 'studio', 'vector', 'analytics'];

// 手元に合わせて版を固定する（API は、ビューをまたぐ読み取りの動きをそろえるため本番と同じ版）
const VERSIONS = { 'postgres-version': '17.4.1.054', 'gotrue-version': 'v2.188.1', 'rest-version': 'v14.5' };

const supabase = (args, options = {}) => execFileSync('npx', ['supabase', ...args, '--workdir', STACK], {
    cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'inherit', 'inherit'], ...options,
});

const prepareMigrations = () => {
    const baseline = readFileSync(join(STACK, 'baseline.sql'), 'utf8');
    const version = baseline.match(/^-- baseline-version: (\d{14})$/m)?.[1];
    if (!version) throw new Error('tests/e2e/stack/baseline.sql に baseline-version がありません');
    rmSync(TARGET, { recursive: true, force: true });
    mkdirSync(TARGET, { recursive: true });
    writeFileSync(join(TARGET, '00000000000000_baseline.sql'), baseline);
    cpSync(join(STACK, 'test-support.sql'), join(TARGET, '00000000000001_test_support.sql'));
    for (const file of readdirSync(SOURCE).filter((f) => f.endsWith('.sql')).sort()) {
        const id = file.slice(0, 14);
        if (id > version || NOT_IN_BASELINE.includes(id)) cpSync(join(SOURCE, file), join(TARGET, file));
    }
    const temp = join(STACK, 'supabase', '.temp');
    mkdirSync(temp, { recursive: true });
    for (const [name, value] of Object.entries(VERSIONS)) writeFileSync(join(temp, name), value);
};

// 本番の public スキーマの構造だけ（データなし）を書き出す。リポジトリは公開なので、秘密の値が混ざっていないかも見る
const writeBaseline = (version) => {
    if (!/^\d{14}$/.test(version ?? '')) throw new Error('本番に適用済みの最後のマイグレーションの番号（14桁）を付けてください');
    const file = join(STACK, 'baseline.tmp.sql');
    try {
        execFileSync('npx', ['supabase', 'db', 'dump', '--linked', '-s', 'public', '-f', file], {
            cwd: ROOT, shell: process.platform === 'win32', stdio: ['ignore', 'inherit', 'inherit'],
        });
        const dump = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
            // テストから本番へ通知が飛ばないよう、LINE WORKS の送信先を無効な宛先にする
            .replace(/https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/lineworks-dispatch/g, 'http://127.0.0.1:9/e2e-disabled')
            .replace(/\n{3,}/g, '\n\n').trim();
        const suspicious = dump.match(/^.*(?:supabase\.co|https:\/\/|eyJ[\w-]{10,}|sb_secret_|PRIVATE KEY).*$/m)
            ?? dump.match(/^(?:INSERT INTO|COPY ).*$/m);
        if (suspicious) throw new Error(`公開してはいけない値かもしれない行があるので中止しました: ${suspicious[0].slice(0, 120)}`);
        const old = readFileSync(join(STACK, 'baseline.sql'), 'utf8');
        const header = old.slice(0, old.indexOf('SET statement_timeout')).replace(/^-- baseline-version: .*$/m, `-- baseline-version: ${version}`);
        writeFileSync(join(STACK, 'baseline.sql'), `${header}${dump}\n\nRESET ALL;\n`);
    } finally {
        rmSync(file, { force: true });
    }
};

const commands = {
    start: () => { prepareMigrations(); supabase(['start', '-x', EXCLUDED.join(',')]); },
    reset: () => { prepareMigrations(); supabase(['db', 'reset', '--local']); },
    stop: () => supabase(['stop', '--no-backup']),
    baseline: () => writeBaseline(process.argv[3]),
};

const command = commands[process.argv[2]];
if (!command) {
    console.error('使い方: node scripts/e2e-stack.mjs start|reset|stop|baseline <番号>');
    process.exit(1);
}
command();
