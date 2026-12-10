#!/usr/bin/env node
/**
 * ビルド後の JS の大きさが上限を超えていないかを確かめる（docs/roadmap.md P0-3）。
 * `npm run build` のあとに `npm run check:bundle` で実行する。CI でも毎回回す。
 *
 * 上限は 2026-12-10 時点の大きさ（main が約 4.64MB、JS 全体が約 4.65MB）に1割ほどの余裕を足したもの。
 * 大きなライブラリを足して超えたときは、遅延読み込み（dynamic import）で分けられないかを先に考え、
 * それでも必要なら、理由を添えて上限を上げる。
 */
import { readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(ROOT, 'dist', 'assets');

const LIMITS = {
    largestChunk: 5_100_000, // 1つの JS ファイルの上限（バイト）
    totalJs: 5_200_000, // JS 全体の上限（バイト）
};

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
if (errors.length > 0) {
    for (const e of errors) console.error(`NG: ${e}`);
    process.exit(1);
}
console.log('OK: 上限内です');
