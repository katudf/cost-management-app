#!/usr/bin/env node
/**
 * anon から呼べてはいけない RPC（scripts/anon-forbidden-rpcs.json）について、
 * マイグレーションで anon から EXECUTE を外していることを確かめる（docs/roadmap.md P0-3）。
 * 外部への接続はせず、リポジトリの中だけで動く。`npm run check:anon-revokes` で実行する。
 *
 * 判定:
 *   - その関数について `REVOKE ... ON FUNCTION ... FROM ... anon ...` が、どこかのマイグレーションにある
 *   - その REVOKE より後に `DROP FUNCTION` で作り直していない
 *     （CREATE OR REPLACE は権限を引き継ぐが、DROP して作り直すと Supabase の既定で anon に EXECUTE が付く）
 * 副作用のある RPC は本番で呼んで確かめられない（scripts/security-anon-probe.mjs の冒頭を参照）ので、ここで確かめる。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const { rpcs } = JSON.parse(readFileSync(join(ROOT, 'scripts', 'anon-forbidden-rpcs.json'), 'utf8'));

// 行コメント（-- ...）を除いてから、文ごとに見る
const statements = [];
for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/--[^\n]*/g, '');
    for (const stmt of sql.split(';')) statements.push({ file, stmt: stmt.trim() });
}

const nameRe = (name) => new RegExp(`(?:^|[\\s,.("])${name}\\s*\\(`, 'i');
const failures = [];
for (const { name, sideEffect } of rpcs) {
    let lastRevoke = -1;
    let lastDrop = -1;
    statements.forEach(({ stmt }, i) => {
        if (!nameRe(name).test(stmt) && !new RegExp(`\\b${name}\\b`, 'i').test(stmt)) return;
        if (/^revoke\b/i.test(stmt) && /on\s+function/i.test(stmt) && /\bfrom\b[^]*\banon\b/i.test(stmt)
            && new RegExp(`\\b${name}\\b`, 'i').test(stmt)) lastRevoke = i;
        if (/^drop\s+function\b/i.test(stmt) && new RegExp(`\\b${name}\\b`, 'i').test(stmt)) lastDrop = i;
    });
    const mark = sideEffect ? '（副作用あり）' : '';
    if (lastRevoke < 0) {
        failures.push(`${name}${mark}: anon から EXECUTE を外す REVOKE がマイグレーションにありません`);
    } else if (lastDrop > lastRevoke) {
        failures.push(`${name}${mark}: ${statements[lastDrop].file} で DROP して作り直した後に、anon からの REVOKE がありません`);
    } else {
        console.log(`  OK   ${name}${mark}  （${statements[lastRevoke].file}）`);
    }
}

if (failures.length > 0) {
    console.error('\nanon から呼べてしまうおそれのある RPC があります:');
    for (const f of failures) console.error(`  ${f}`);
    console.error('\nマイグレーションに `REVOKE EXECUTE ON FUNCTION public.<関数>(<引数の型>) FROM anon, PUBLIC;` を足してください。');
    process.exit(1);
}
console.log(`OK: ${rpcs.length} 件とも、マイグレーションで anon から EXECUTE を外しています`);
