/**
 * 組織表（部署の階層）の純粋関数。docs/specs/organization-chart.md
 * 承認者のたどり方そのものは DB の resolve_approval_chain() が正（画面は結果を出すだけ）。
 */

const byOrder = (a, b) =>
    (a.display_order ?? 0) - (b.display_order ?? 0) || String(a.name).localeCompare(String(b.name), 'ja') || a.id - b.id;

/**
 * 部署の一覧を木の順に並べ、深さを付けて返す（親が見つからない部署は最上位として扱う）。
 * @param {Array<{ id: number, name: string, parent_id: number|null, display_order?: number }>} departments
 * @returns {Array<object & { depth: number }>}
 */
export const flattenDepartmentTree = (departments) => {
    const list = departments || [];
    const ids = new Set(list.map(d => d.id));
    const children = new Map();
    for (const d of list) {
        const parent = d.parent_id != null && ids.has(d.parent_id) ? d.parent_id : null;
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(d);
    }
    const result = [];
    const visited = new Set();
    const walk = (parentId, depth) => {
        for (const d of (children.get(parentId) || []).slice().sort(byOrder)) {
            if (visited.has(d.id)) continue; // 循環していても止まる（DB で止めているが念のため）
            visited.add(d.id);
            result.push({ ...d, depth });
            walk(d.id, depth + 1);
        }
    };
    walk(null, 0);
    return result;
};

/**
 * ある部署の下にある部署の id（自分を含む）。親の選択肢から外すのに使う。
 * @param {Array<{ id: number, parent_id: number|null }>} departments
 * @param {number} departmentId
 * @returns {Set<number>}
 */
export const getDescendantIds = (departments, departmentId) => {
    const result = new Set([departmentId]);
    let added = true;
    while (added) {
        added = false;
        for (const d of departments || []) {
            if (d.parent_id != null && result.has(d.parent_id) && !result.has(d.id)) {
                result.add(d.id);
                added = true;
            }
        }
    }
    return result;
};

/**
 * 部署の「工事部 ＞ 第1課」形式の名前。
 * @param {Array<{ id: number, name: string, parent_id: number|null }>} departments
 * @param {number|null} departmentId
 */
export const departmentPath = (departments, departmentId) => {
    const byId = new Map((departments || []).map(d => [d.id, d]));
    const names = [];
    const seen = new Set();
    let cursor = byId.get(departmentId);
    while (cursor && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        names.unshift(cursor.name);
        cursor = cursor.parent_id != null ? byId.get(cursor.parent_id) : null;
    }
    return names.join(' ＞ ');
};
