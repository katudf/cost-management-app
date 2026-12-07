// LINE WORKS Bot の送信テスト（本番の Supabase には触れない）
//
// 本番と同じコード（supabase/functions/_shared/lineworks.ts のトークン取得・送信と、
// lineworks-dispatch/handler.ts の本文のまとめ方）で、テスト用の相手に承認の通知の見本を送る。
//
// 使い方:
//   node --experimental-strip-types scripts/lineworks-send-test.mjs            … 送る
//   node --experimental-strip-types scripts/lineworks-send-test.mjs --dry-run  … 本文を表示するだけ（送らない）
//
// 設定はプロジェクト直下の .env.lineworks.local から読む（コミットされない）。
// 認証情報の値は画面に出さない。

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getAccessToken, sendTextMessage } from '../supabase/functions/_shared/lineworks.ts';
import { composeChunks } from '../supabase/functions/lineworks-dispatch/handler.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env.lineworks.local');
const dryRun = process.argv.includes('--dry-run');

function loadEnv(file) {
    if (!existsSync(file)) throw new Error(`${file} がありません。`);
    const env = {};
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
        if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    return env;
}

const env = loadEnv(envFile);
const required = ['LINEWORKS_CLIENT_ID', 'LINEWORKS_CLIENT_SECRET', 'LINEWORKS_SERVICE_ACCOUNT',
    'LINEWORKS_BOT_ID', 'LINEWORKS_PRIVATE_KEY_FILE', 'LINEWORKS_TEST_USER_ID'];
const missing = required.filter(k => !env[k]);
if (missing.length > 0 && !dryRun) {
    console.error(`.env.lineworks.local に未入力の項目があります: ${missing.join(', ')}`);
    process.exit(1);
}

// 通知の見本（DB のトリガーが作る本文と同じ形）。テストと分かるように頭に付ける
const samples = [
    '【残業の承認待ち】\nA棟 12/3 テスト 太郎\n時間外 2.0 時間（うち早出 1.0 時間）\n理由: 足場の撤去\n作業員画面から承認してください。',
    '【残業が承認されました】\nA棟 12/2 テスト 太郎\n時間外 1.5 時間\n承認: テスト 職長',
    '【作業手当の承認待ち】\nA棟 12/3 テスト 太郎\n作業手当（ケレン・下塗り）\n作業員画面から承認してください。',
].map((message, i) => ({ id: i + 1, message: `［テスト送信］\n${message}` }));
const chunks = composeChunks(samples, 'https://example.com/worker.html');

if (dryRun) {
    chunks.forEach((c, i) => console.log(`--- ${i + 1} 通目（${c.text.length} 文字）---\n${c.text}\n`));
    process.exit(0);
}

const keyFile = env.LINEWORKS_PRIVATE_KEY_FILE;
if (!existsSync(keyFile)) {
    console.error('LINEWORKS_PRIVATE_KEY_FILE のファイルが見つかりません。パスを確認してください。');
    process.exit(1);
}

const config = {
    clientId: env.LINEWORKS_CLIENT_ID,
    clientSecret: env.LINEWORKS_CLIENT_SECRET,
    serviceAccount: env.LINEWORKS_SERVICE_ACCOUNT,
    privateKey: readFileSync(keyFile, 'utf8'),
    botId: env.LINEWORKS_BOT_ID,
};

try {
    console.log('1. アクセストークンを取得しています…');
    const token = await getAccessToken(config);
    console.log('   OK（トークンは表示しません）');

    console.log(`2. ${chunks.length} 通を送ります…`);
    for (const [i, c] of chunks.entries()) {
        await sendTextMessage(config, token, env.LINEWORKS_TEST_USER_ID, c.text);
        console.log(`   ${i + 1} 通目 OK（${c.text.length} 文字）`);
    }
    console.log('完了しました。LINE WORKS に Bot からのメッセージが届いたか確認してください。');
} catch (e) {
    // エラー本文は LINE WORKS の応答。Client Secret などの値は含まれない
    console.error('失敗しました:', e instanceof Error ? e.message : e);
    process.exit(1);
}
