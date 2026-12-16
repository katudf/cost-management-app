import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_SOURCE, STAFF_ROLE } from './constants';
import { LEAVE_KIND, LEAVE_PART, parseLeaveTitle } from './leaveUtils';
import { addDays } from './paidLeaveUtils';
import { todayInJapan } from './resignation';

/**
 * 「休み」画面（有給・振休の入り口を 1 つにまとめた画面。docs/specs/paid-leave.md §11）の判定。
 */

/** 作業員本人が選べる日: 過去 60 日から 1 年先まで（G9。DB の save_worker_day_leave と同じ） */
export const LEAVE_SELF_PAST_DAYS = 60;
export const LEAVE_SELF_FUTURE_DAYS = 365;

/** 日付の制限をしない（代理入力・事務所）担当者の役割 */
const UNRESTRICTED_ROLES = [STAFF_ROLE.ADMIN, STAFF_ROLE.SYSTEM_ADMIN, STAFF_ROLE.OFFICE];

/** 担当者の役割が、日付や承認済みの変更の制限を受けないか（事務・管理者） */
export const isLeaveUnrestrictedRole = (role) => UNRESTRICTED_ROLES.includes(role);

/** 作業員本人が選べる日の範囲 { min, max } */
export const leaveSelfDateRange = (today) => ({
    min: addDays(today, -LEAVE_SELF_PAST_DAYS),
    max: addDays(today, LEAVE_SELF_FUTURE_DAYS),
});

/** その日を「休み」画面から直せるか */
export const isLeaveDateEditable = (date, today, unrestricted) => {
    if (!date) return false;
    if (unrestricted) return true;
    const { min, max } = leaveSelfDateRange(today);
    return date >= min && date <= max;
};

/** 一覧に出す最初の日（過去 60 日） */
export const leaveListFrom = (today) => addDays(today, -LEAVE_SELF_PAST_DAYS);

const ACTIVE = [PAID_LEAVE_REQUEST_STATUS.PENDING, PAID_LEAVE_REQUEST_STATUS.APPROVED];

/** 配置表の行に結びついた有給の申請（承認待ち・承認済み）。結びつきが無ければ同じ日・同じ時間帯の申請 */
export const requestForLeaveRow = (row, requests) => {
    const list = (requests || []).filter(r => ACTIVE.includes(r.status));
    return list.find(r => r.assignment_id === row.id)
        || list.find(r => r.leave_date === row.date && r.part === parseLeaveTitle(row.title)?.part)
        || null;
};

/**
 * 配置表に行のない承認待ちの申請（以前の事前の申請で、承認されるまで配置表に入らないもの）。
 * savedRows を渡すと、その日の行に結びついたものを除く。
 */
export const orphanPendingRequests = (requests, savedRows = []) => (requests || []).filter(r =>
    r.status === PAID_LEAVE_REQUEST_STATUS.PENDING
    && !(r.assignment_id && savedRows.some(row => row.id === r.assignment_id))
    && !savedRows.some(row => parseLeaveTitle(row.title)?.kind === LEAVE_KIND.PAID && parseLeaveTitle(row.title)?.part === r.part));

/**
 * 作業員本人が変えられない、承認済みの有給の時間帯（G6: 休む日の当日以後）。
 * 終日なら [full]、半日なら [am] / [pm]。残りの時間帯は直せる。事務・管理者（代理入力を含む）は制限しない。
 * @returns {string[]}
 */
export const lockedLeaveParts = (date, requests, today, unrestricted) => {
    if (unrestricted || !date || date > today) return [];
    return [...new Set((requests || [])
        .filter(r => r.leave_date === date && r.status === PAID_LEAVE_REQUEST_STATUS.APPROVED)
        .map(r => r.part))];
};

/**
 * その日の入力の変更を、有給の残りと承認済みの固定から判定する（「休み」画面の 1 日分の入力。G2a・G6）。
 * DB（save_worker_day_leave）と同じく、入れ替えで消える有給（承認待ちは取り下げ、承認済みは取り消し）の日数を
 * 使える残りに戻してから、新しく入れる有給の日数と比べる。
 * @param {object} p
 * @param {Array<{ title: string }>} p.entries 入力中の休み
 * @param {Array<{ id: number, title: string }>} p.savedRows 保存済みの休みの行
 * @param {Array} p.requests その日の有給の申請
 * @param {number|null} p.available 使える残り（承認待ちを引いた分。読めなければ null）
 * @param {string} p.date
 * @param {string} p.today
 * @param {boolean} p.unrestricted
 */
export const evaluateLeaveChange = ({ entries, savedRows, requests, available, date, today, unrestricted }) => {
    const isPaid = (title) => parseLeaveTitle(title)?.kind === LEAVE_KIND.PAID;
    const weight = (title) => parseLeaveTitle(title)?.weight || 0;
    const newPaidDays = (entries || [])
        .filter(e => isPaid(e.title) && !(savedRows || []).some(r => r.title === e.title))
        .reduce((n, e) => n + weight(e.title), 0);
    const freedDays = (savedRows || [])
        .filter(r => isPaid(r.title) && !(entries || []).some(e => e.title === r.title))
        .filter(r => ACTIVE.includes(requestForLeaveRow({ ...r, date }, requests)?.status))
        .reduce((n, r) => n + weight(r.title), 0);
    const availableForChange = available === null || available === undefined ? null : Number(available) + freedDays;
    const paidShort = availableForChange !== null && newPaidDays > 0 && newPaidDays > availableForChange;
    const lockedParts = lockedLeaveParts(date, requests, today, unrestricted);
    return {
        newPaidDays,
        availableForChange,
        paidShort,
        // 今日以後は残りが足りなければ保存できない。過ぎた日は保存でき、承認者に知らせる
        blockedByBalance: paidShort && date >= today,
        lockedParts,
        // 終日の承認済みが固定なら、その日は何も直せない
        fullyLocked: lockedParts.includes(LEAVE_PART.FULL),
    };
};

/**
 * 「自分の休み」の一覧（有給と振休をまとめる。G5）。
 * rows: 配置表の有給・振休の行（date, title, substitute_for_date, id）。requests: 有給の申請。
 * 却下された有給は、同じ日・重なる時間帯に別の休みが無いときだけ出す。
 * @returns {{ upcoming: Array, past: Array }} upcoming は今日以後の日付の昇順、past は過去の降順
 */
export const buildLeaveList = (rows, requests, today) => {
    const items = (rows || []).map(row => {
        const parsed = parseLeaveTitle(row.title);
        if (!parsed) return null;
        const request = parsed.kind === LEAVE_KIND.PAID ? requestForLeaveRow(row, requests) : null;
        return {
            key: `row-${row.id}`,
            date: row.date,
            title: row.title,
            kind: parsed.kind,
            part: parsed.part,
            substituteForDate: row.substitute_for_date || null,
            status: parsed.kind === LEAVE_KIND.SUBSTITUTE ? 'registered' : (request?.status || 'no_request'),
            request,
        };
    }).filter(Boolean);
    // 配置表に行のない承認待ちの申請（以前の事前の申請）も出す。押すとその日を開き、そこで取り下げられる
    const linked = new Set(items.map(i => i.request?.id).filter(Boolean));
    (requests || []).filter(r => r.status === PAID_LEAVE_REQUEST_STATUS.PENDING && !linked.has(r.id)).forEach(r => {
        items.push({
            key: `request-${r.id}`,
            date: r.leave_date,
            title: r.part === LEAVE_PART.FULL ? LEAVE_KIND.PAID : `${LEAVE_KIND.PAID}(${r.part === LEAVE_PART.AM ? '午前' : '午後'})`,
            kind: LEAVE_KIND.PAID,
            part: r.part,
            substituteForDate: null,
            status: PAID_LEAVE_REQUEST_STATUS.PENDING,
            request: r,
        });
    });
    const overlaps = (a, b) => a === b || a === LEAVE_PART.FULL || b === LEAVE_PART.FULL;
    (requests || []).filter(r => r.status === PAID_LEAVE_REQUEST_STATUS.REJECTED).forEach(r => {
        const covered = items.some(i => i.date === r.leave_date && overlaps(i.part, r.part))
            || (requests || []).some(o => o.id !== r.id && o.leave_date === r.leave_date && overlaps(o.part, r.part)
                && (ACTIVE.includes(o.status) || (o.status === PAID_LEAVE_REQUEST_STATUS.REJECTED && o.id > r.id)));
        if (covered) return;
        items.push({
            key: `rejected-${r.id}`,
            date: r.leave_date,
            title: r.part === LEAVE_PART.FULL ? LEAVE_KIND.PAID : `${LEAVE_KIND.PAID}(${r.part === LEAVE_PART.AM ? '午前' : '午後'})`,
            kind: LEAVE_KIND.PAID,
            part: r.part,
            substituteForDate: null,
            status: PAID_LEAVE_REQUEST_STATUS.REJECTED,
            request: r,
        });
    });
    const partOrder = { [LEAVE_PART.FULL]: 0, [LEAVE_PART.AM]: 1, [LEAVE_PART.PM]: 2 };
    const byDate = (dir) => (a, b) => (a.date === b.date ? partOrder[a.part] - partOrder[b.part] : (a.date < b.date ? -dir : dir));
    return {
        upcoming: items.filter(i => i.date >= today).sort(byDate(1)),
        past: items.filter(i => i.date < today).sort(byDate(-1)),
    };
};

/** 一覧の状態の表示名（振休は承認が無いので「登録済み」） */
export const LEAVE_ITEM_STATUS_LABEL = {
    registered: '登録済み',
    no_request: '申請なし（以前の記録）',
    [PAID_LEAVE_REQUEST_STATUS.PENDING]: '承認待ち',
    [PAID_LEAVE_REQUEST_STATUS.APPROVED]: '承認済み',
    [PAID_LEAVE_REQUEST_STATUS.REJECTED]: '却下',
};

/**
 * 承認者に見せる「事前／事後」と「代理」（G8）。
 * 申請した日（日本時間）が休む日より前なら「事前」、当日以後なら「事後（急な休み）」。
 * 事務所・担当者が本人の代わりに入れた申請（source = admin）は「代理（〇〇さんが入力）」を足す。
 * @returns {{ timing: string, proxy: string|null }}
 */
export const describeRequestOrigin = (request) => {
    const requestedOn = request?.created_at ? todayInJapan(new Date(request.created_at)) : null;
    const timing = requestedOn && requestedOn < request.leave_date ? '事前' : '事後（急な休み）';
    const proxy = request?.source === PAID_LEAVE_REQUEST_SOURCE.ADMIN
        ? (request.requested_by_name ? `代理（${request.requested_by_name} さんが入力）` : '代理（事務所が入力）')
        : null;
    return { timing, proxy };
};

/** describeRequestOrigin を 1 行の文字にする */
export const requestOriginText = (request) => {
    const { timing, proxy } = describeRequestOrigin(request);
    return proxy ? `${timing}・${proxy}` : timing;
};
