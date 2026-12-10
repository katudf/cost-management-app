/**
 * PurchaseLedgerTab.jsx に3箇所べた書きされていた「金額が未入力のとき数量×単価で
 * 補完する」ロジックの一本化（§9.23）。
 *
 * 空文字は「未入力」を意味するため、数量・単価のいずれかが空文字の場合は
 * フォールバック計算をしない（Number('') は 0 になってしまい、誤って
 * 金額0円と表示されるのを防ぐ）。
 */
export const computeAmountFallback = (row) => {
    const rawAmount = row?.amount;
    if (rawAmount !== null && rawAmount !== undefined && rawAmount !== '') {
        const n = Number(rawAmount);
        return Number.isFinite(n) ? n : null;
    }

    if (row?.quantity === null || row?.quantity === undefined || row?.quantity === '') return null;
    if (row?.unit_price === null || row?.unit_price === undefined || row?.unit_price === '') return null;

    const q = Number(row.quantity);
    const p = Number(row.unit_price);
    if (isNaN(q) || isNaN(p)) return null;

    return q * p;
};

/**
 * 工事名を現場との照合用にそろえる（docs/roadmap.md P1-8）。
 * NFKC 正規化（全角英数・全角スペースを半角に）→ 空白をすべて除く → 小文字。
 * マイグレーション 20261210020000_purchase_records_project_id.sql の既存データの照合と同じ規則にしている。
 * @param {unknown} name 工事名
 * @returns {string} そろえた名前（空・null は ''）
 */
export const normalizeProjectNameForMatch = (name) => {
    if (name === null || name === undefined) return '';
    return String(name).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
};

/**
 * 現場一覧から「そろえた名前 → 現場 id」の索引を作る。
 * 同じ名前にそろう現場が 2 つ以上あるときは、どれか決められないので null を入れる。
 * @param {Array<{id: number, name: string|null}>} projects 現場一覧
 * @returns {Map<string, number|null>}
 */
export const buildProjectNameIndex = (projects) => {
    const index = new Map();
    for (const p of projects || []) {
        const key = normalizeProjectNameForMatch(p?.name);
        if (!key || p?.id === null || p?.id === undefined) continue;
        index.set(key, index.has(key) ? null : p.id);
    }
    return index;
};

/**
 * 工事名から現場 id を探す。一意に一致したときだけ id を返し、それ以外（不一致・同名の現場が複数）は null。
 * @param {unknown} projectName 工事名
 * @param {Map<string, number|null>} index buildProjectNameIndex の戻り値
 * @returns {number|null}
 */
export const matchProjectIdByName = (projectName, index) => {
    const key = normalizeProjectNameForMatch(projectName);
    if (!key || !index) return null;
    return index.get(key) ?? null;
};

/**
 * 取り込む行に現場 id を付ける。
 * - fixedProjectId を渡したとき: すべての行をその現場に紐付ける（取り込み時に現場を選んだ場合）
 * - 渡さないとき: 行ごとに工事名で照合し、一意に一致した行だけ紐付ける
 * @param {Array<object>} records project_name を持つ行
 * @param {Array<{id: number, name: string|null}>} projects 現場一覧
 * @param {number|null} [fixedProjectId] 取り込み先として選んだ現場 id
 * @returns {{records: Array<object>, linked: number}} project_id を付けた新しい配列と、紐付いた件数
 */
export const attachProjectIds = (records, projects, fixedProjectId = null) => {
    const hasFixed = fixedProjectId !== null && fixedProjectId !== undefined && fixedProjectId !== '';
    const index = hasFixed ? null : buildProjectNameIndex(projects);
    let linked = 0;
    const out = (records || []).map(r => {
        const projectId = hasFixed ? Number(fixedProjectId) : matchProjectIdByName(r?.project_name, index);
        if (projectId !== null) linked++;
        return { ...r, project_id: projectId };
    });
    return { records: out, linked };
};
