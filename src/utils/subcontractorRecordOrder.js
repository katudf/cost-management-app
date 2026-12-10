/**
 * 実績入力の「協力業者実績入力」の表に出す順番を決める。
 *
 * - 画面を開いたとき（現場を切り替えたとき）は、日付の昇順に並べる。
 *   同じ日付なら作成日時の順、それも同じなら id の順にする
 * - 一度並べたら、その順番を保つ。日付を書き換えても行は動かさない
 *   （入力の途中で行が移動すると、どの行を直していたか分からなくなるため）
 * - あとから増えた行（「業者1件追加」など）は、最下行に足す
 *
 * id は UUID なので、id の順は作成順にならない。作成順は created_at で判断する。
 */

const compareRecords = (a, b) => (
    String(a.date || '').localeCompare(String(b.date || ''))
    || String(a.created_at || '').localeCompare(String(b.created_at || ''))
    || String(a.id).localeCompare(String(b.id))
);

/**
 * 日付の昇順に並べる。
 * @param {Array<{id: string, date?: string, created_at?: string}>} records
 * @returns {Array} 並べ替えた新しい配列（元の配列は変えない）
 */
export const sortSubcontractorRecords = (records) => [...(records || [])].sort(compareRecords);

/**
 * 前回の表示順を保ったまま並べる。
 * @param {Array<{id: string, date?: string, created_at?: string}>} records 今の記録
 * @param {string[]|null} previousIds 前回の表示順の id。null なら日付の昇順で並べ直す
 * @returns {{ records: Array, ids: string[] }} 表示する順の記録と、その id の並び（次回の previousIds）
 */
export const keepSubcontractorRecordOrder = (records, previousIds) => {
    const list = records || [];
    if (!previousIds) {
        const sorted = sortSubcontractorRecords(list);
        return { records: sorted, ids: sorted.map(r => r.id) };
    }
    const byId = new Map(list.map(r => [r.id, r]));
    const kept = previousIds.map(id => byId.get(id)).filter(Boolean);
    const known = new Set(previousIds);
    const added = sortSubcontractorRecords(list.filter(r => !known.has(r.id)));
    const ordered = [...kept, ...added];
    return { records: ordered, ids: ordered.map(r => r.id) };
};
