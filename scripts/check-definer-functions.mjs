#!/usr/bin/env node
/**
 * マイグレーションから SECURITY DEFINER の関数を抜き出し、確認済みの一覧
 * （scripts/security-definer-functions.json）に無いものがあれば失敗する（docs/roadmap.md P0-3）。
 *
 * SECURITY DEFINER の関数は RLS を迂回するため、anon / PUBLIC から EXECUTE を外し忘れると
 * 未認証で呼べてしまう（scripts/security-anon-probe.mjs の冒頭を参照）。
 * 新しい関数を足したら、次の2つを確かめてから一覧に名前を足す:
 *   1. マイグレーションで `REVOKE EXECUTE ... FROM anon, PUBLIC` しているか（anon に開く関数なら、その理由）
 *   2. anon から呼べてはいけない関数なら、security-anon-probe.mjs の FORBIDDEN_RPCS にも足したか
 * 関数を DROP したら一覧から消す（消し忘れは警告だけ出す）。
 *
 * 外部への接続はせず、リポジトリの中だけで動く。`npm run check:definer` で実行する。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const REVIEWED_FILE = join(ROOT, 'scripts', 'security-definer-functions.json');

// マイグレーションを古い順に読み、最後に定義された内容で SECURITY DEFINER かどうかを決める
const functions = new Map();
for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8');
    // CREATE と DROP を出てきた順に処理する（同じファイルで DROP → CREATE し直す場合があるため）
    const re = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?([a-z0-9_]+)"?|drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)/gi;
    let m;
    while ((m = re.exec(sql))) {
        if (m[2]) { functions.delete(m[2]); continue; }
        // 文の終わりまで（本体 $tag$...$tag$ の後ろに SECURITY DEFINER を書く場合もある）を見る
        const rest = sql.slice(m.index);
        const open = rest.match(/\$([a-z_]*)\$/i);
        let stmt = rest;
        if (open) {
            const tag = open[0];
            const bodyStart = open.index + tag.length;
            const bodyEnd = rest.indexOf(tag, bodyStart);
            const afterBody = bodyEnd >= 0 ? bodyEnd + tag.length : bodyStart;
            const semi = rest.indexOf(';', afterBody);
            stmt = rest.slice(0, open.index) + rest.slice(afterBody, semi >= 0 ? semi : undefined);
        }
        functions.set(m[1], { definer: /security\s+definer/i.test(stmt), file });
    }
}
const definers = [...functions].filter(([, v]) => v.definer).map(([name, v]) => ({ name, file: v.file }));

const reviewed = new Set(JSON.parse(readFileSync(REVIEWED_FILE, "utf8")).functions);
const unreviewed = definers.filter((f) => !reviewed.has(f.name));
const definerNames = new Set(definers.map((f) => f.name));
const stale = [...reviewed].filter((name) => !definerNames.has(name));

console.log(`SECURITY DEFINER の関数: ${definers.length} 件（確認済み ${reviewed.size} 件）`);
for (const name of stale) console.warn(`警告: 一覧にあるがマイグレーションに無い（DROP 済み？）: ${name}`);
if (unreviewed.length > 0) {
    console.error('\n確認済みの一覧に無い SECURITY DEFINER の関数があります:');
    for (const f of unreviewed) console.error(`  ${f.name}  （${f.file}）`);
    console.error('\nanon / PUBLIC から EXECUTE を外しているかを確かめ、必要なら security-anon-probe.mjs に足してから、');
    console.error('scripts/security-definer-functions.json に名前を足してください。');
    process.exit(1);
}
console.log('OK: すべて確認済みの一覧にあります');
