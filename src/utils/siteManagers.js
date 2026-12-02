/**
 * 現場管理者（Projects.site_manager_1〜4_worker_id）の判定をまとめる。
 * 1 番目の人が「管理者の残業」の承認者、1〜4 番目の人の残業は 1 番目の人が承認する。
 * それ以外の人の残業は担当職長（foreman_worker_id）が承認する。管理者が 0 人の現場は職長が全員分を承認する。
 * DB 側の判定（is_site_manager_member / is_site_manager_approver）と同じ考え方を画面に置く。
 * 設計: docs/specs/site-manager-overtime-approval.md
 */

export const SITE_MANAGER_SLOTS = 4;

export const SITE_MANAGER_COLUMNS = [
    'site_manager_1_worker_id',
    'site_manager_2_worker_id',
    'site_manager_3_worker_id',
    'site_manager_4_worker_id',
];

const toId = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const trimName = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * 現場の管理者 4 枠を、枠の順に返す（空いた枠は null）。
 * @param {object|null|undefined} project
 * @returns {(number|null)[]}
 */
export function getSiteManagerSlots(project) {
    return SITE_MANAGER_COLUMNS.map(col => toId(project?.[col]));
}

/**
 * 現場の管理者の作業員 ID を、枠の順に空きを除いて返す。
 * @param {object|null|undefined} project
 * @returns {number[]}
 */
export function getSiteManagerIds(project) {
    return getSiteManagerSlots(project).filter(id => id !== null);
}

/**
 * 管理者 4 枠を上に詰める（空き・重複を除く）。保存する前に使う。
 * @param {(number|string|null|undefined)[]} ids
 * @returns {(number|null)[]} 長さ 4 の配列
 */
export function packSiteManagerIds(ids) {
    const packed = [];
    for (const v of ids || []) {
        const id = toId(v);
        if (id !== null && !packed.includes(id)) packed.push(id);
    }
    return SITE_MANAGER_COLUMNS.map((_, i) => packed[i] ?? null);
}

/**
 * 4 枠の配列を Projects の列の形にする。
 * @param {(number|null)[]} ids - packSiteManagerIds の戻り値
 * @returns {Record<string, number|null>}
 */
export function toSiteManagerColumns(ids) {
    return Object.fromEntries(SITE_MANAGER_COLUMNS.map((col, i) => [col, ids[i] ?? null]));
}

/**
 * 管理者の承認者（1 番目の人）の作業員 ID。管理者がいなければ null。
 * @param {object|null|undefined} project
 * @returns {number|null}
 */
export function getSiteManagerApproverId(project) {
    return toId(project?.site_manager_1_worker_id);
}

/**
 * その作業員が、その現場の管理者 1 番目（管理者の残業の承認者）か。
 * @param {object|null|undefined} project
 * @param {number|string|null|undefined} workerId
 */
export function isSiteManagerApprover(project, workerId) {
    const approverId = getSiteManagerApproverId(project);
    return approverId !== null && toId(workerId) === approverId;
}

/**
 * 現場の管理者 1〜4 番目の名前（前後の空白を除く）。
 * @param {object|null|undefined} project
 * @param {{id:number, name:string}[]} workers
 * @returns {Set<string>}
 */
export function getSiteManagerNames(project, workers) {
    const ids = getSiteManagerIds(project);
    const names = new Set();
    for (const w of workers || []) {
        if (ids.includes(toId(w.id))) {
            const n = trimName(w.name);
            if (n) names.add(n);
        }
    }
    return names;
}

/**
 * 申請者名が、その現場の管理者 1〜4 番目のだれかか。
 * 残業申請（OvertimeApprovals）は worker_name しか持たないので、DB と同じく名前で比べる。
 * @param {object|null|undefined} project
 * @param {{id:number, name:string}[]} workers
 * @param {string} workerName
 */
export function isSiteManagerMember(project, workers, workerName) {
    const n = trimName(workerName);
    return n !== '' && getSiteManagerNames(project, workers).has(n);
}

/**
 * その人の残業を誰が承認するか。
 * @param {object|null|undefined} project
 * @param {{id:number, name:string}[]} workers
 * @param {string} workerName - 申請者（日報を書いている人）の名前
 * @returns {{ kind: 'self'|'site_manager'|'foreman'|'none', name: string }}
 *   self: 申請者自身が管理者 1 番目（自己承認）／site_manager: 管理者 1 番目が承認／
 *   foreman: 職長が承認／none: 承認者が決まっていない
 */
export function resolveOvertimeApprover(project, workers, workerName) {
    const nameOf = (id) => trimName((workers || []).find(w => toId(w.id) === id)?.name);
    if (isSiteManagerMember(project, workers, workerName)) {
        const approverName = nameOf(getSiteManagerApproverId(project));
        if (approverName && approverName === trimName(workerName)) return { kind: 'self', name: approverName };
        return { kind: 'site_manager', name: approverName };
    }
    const foremanId = toId(project?.foreman_worker_id);
    if (foremanId === null) return { kind: 'none', name: '' };
    return { kind: 'foreman', name: nameOf(foremanId) };
}

/**
 * 承認待ちの残業申請を、管理者の申請とそれ以外に分ける。
 * @param {Array<{project_id:number, worker_name:string}>} approvals
 * @param {object[]} projects
 * @param {{id:number, name:string}[]} workers
 * @returns {{ managerApps: Array, otherApps: Array }}
 */
export function splitApprovalsBySiteManager(approvals, projects, workers) {
    const managerApps = [];
    const otherApps = [];
    for (const a of approvals || []) {
        const project = (projects || []).find(p => Number(p.id) === Number(a.project_id));
        if (isSiteManagerMember(project, workers, a.worker_name)) managerApps.push(a);
        else otherApps.push(a);
    }
    return { managerApps, otherApps };
}
