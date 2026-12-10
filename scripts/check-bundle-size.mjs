#!/usr/bin/env node
/**
 * ビルド後の JS の大きさが上限を超えていないかを確かめる（docs/roadmap.md P0-3）。
 * `npm run build` のあとに `npm run check:bundle` で実行する。CI でも毎回回す。
 *
 * 2026-12-10 に P1-1（画面ごとの分割・PDF/Excel の遅延読み込み）を入れ、main が約 4.64MB だったのを分けた。
 * 上限は分割後の大きさに余裕を足したもの。PDF（react-pdf）と Excel（xlsx）のチャンクはボタンを押したときだけ読むので別枠にし、
 * それ以外（画面を開くと読むもの）は 1 ファイル 400KB までにする。
 * 大きなライブラリを足して超えたときは、遅延読み込み（dynamic import）で分けられないかを先に考え、
 * それでも必要なら、理由を添えて上限を上げる。
 */
import { readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(ROOT, 'dist', 'assets');

const LIMITS = {
    largestChunk: 1_600_000, // 1つの JS ファイルの上限（バイト）。今の最大は react-pdf の約 1.45MB
    appChunk: 400_000, // 遅延読み込みのライブラリ以外の 1 ファイルの上限。今の最大は vendor-supabase の約 0.2MB
    totalJs: 4_400_000, // JS 全体の上限（バイト）。今は約 3.94MB
};
// ボタンを押したときだけ読み込む重いライブラリのチャンク
const LAZY_LIBRARY = /^(react-pdf\.browser|xlsx\.min)-/;

let files;
try {
    files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
} catch {
    console.error('dist/assets がありません。先に npm run build を実行してください。');
    process.exit(2);
}

const sizes = files.map((f) => ({ file: f, bytes: statSync(join(ASSETS, f)).size }))
    .sort((a, b) => b.bytes - a.bytes);
const total = sizes.reduce((sum, s) => sum + s.bytes, 0);
const largest = sizes[0] ?? { file: '(なし)', bytes: 0 };
const mb = (n) => `${(n / 1_000_000).toFixed(2)}MB`;

console.log('JS ファイル（大きい順）:');
for (const s of sizes.slice(0, 5)) console.log(`  ${mb(s.bytes).padStart(8)}  ${s.file}`);
console.log(`最大: ${mb(largest.bytes)}（上限 ${mb(LIMITS.largestChunk)}） / 合計: ${mb(total)}（上限 ${mb(LIMITS.totalJs)}）`);

const errors = [];
if (largest.bytes > LIMITS.largestChunk) errors.push(`最大の JS（${largest.file}）が上限を超えています`);
if (total > LIMITS.totalJs) errors.push('JS 全体が上限を超えています');
for (const s of sizes.filter((x) => !LAZY_LIBRARY.test(x.file) && x.bytes > LIMITS.appChunk)) {
    errors.push(`${s.file}（${mb(s.bytes)}）が画面用チャンクの上限 ${mb(LIMITS.appChunk)} を超えています。重い部品を動的 import にできないか確かめてください`);
}
if (errors.length > 0) {
    for (const e of errors) console.error(`NG: ${e}`);
    process.exit(1);
}
console.log('OK: 上限内です');
