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
// MIGRATIONS_DIR はこのスクリプトの動作確認用（既定はリポジトリのマイグレーション）
const MIGRATIONS = process.env.MIGRATIONS_DIR || join(ROOT, 'supabase', 'migrations');
const REVIEWED_FILE = join(ROOT, 'scripts', 'security-definer-functions.json');

// マイグレーションを古い順に読み、最後に定義された内容で SECURITY DEFINER かどうかを決める
const functions = new Map();
// 行コメント・ブロックコメントを除く（コメント中の CREATE / DROP を拾わないため）。
// ドル引用（$$...$$）の中はそのまま残す（本体の中の -- は文字列のこともあるが、判定には使わない）
const stripComments = (sql) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '');
// 関数名: public.fn / "public"."fn" / fn / "fn"。public 以外のスキーマは対象外（API から呼べないため）
const NAME = String.raw`(?:(?:"?public"?)\.)?"?([a-z0-9_]+)"?(?!\s*\.)`;

for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = stripComments(readFileSync(join(MIGRATIONS, file), 'utf8'));
    // CREATE と DROP を出てきた順に処理する（同じファイルで DROP → CREATE し直す場合があるため）
    const re = new RegExp(String.raw`create\s+(?:or\s+replace\s+)?function\s+${NAME}\s*\(|drop\s+function\s+(?:if\s+exists\s+)?([^;]+);`, 'gi');
    let m;
    while ((m = re.exec(sql))) {
        if (m[2] !== undefined) {
            // DROP FUNCTION a(int), public.b(text) … のように複数書けるので、全部の名前を消す
            const nameRe = new RegExp(String.raw`${NAME}\s*(?:\(|,|$)`, 'gi');
            let d;
            while ((d = nameRe.exec(m[2]))) {
                if (!['cascade', 'restrict'].includes(d[1].toLowerCase())) functions.delete(d[1]);
            }
            continue;
        }
        // 文の終わりまで（本体の後ろに SECURITY DEFINER を書く場合もある）を見る。
        // 本体は $tag$...$tag$ か '...'（引用符）。本体の中身は判定に使わない
        const rest = sql.slice(m.index);
        const open = rest.match(/\$([a-z_]*)\$|\bas\s+'/i);
        let stmt = rest.slice(0, rest.indexOf(';') >= 0 ? rest.indexOf(';') : undefined);
        if (open) {
            let afterBody;
            if (open[0].startsWith('$')) {
                const bodyEnd = rest.indexOf(open[0], open.index + open[0].length);
                afterBody = bodyEnd >= 0 ? bodyEnd + open[0].length : open.index + open[0].length;
            } else {
                // 引用符の本体: '' は本体の中の引用符なので読み飛ばし、対になっていない ' で終わる
                let i = open.index + open[0].length;
                while (i < rest.length) {
                    if (rest[i] === "'") {
                        if (rest[i + 1] === "'") { i += 2; continue; }
                        break;
                    }
                    i++;
                }
                afterBody = i + 1;
            }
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
