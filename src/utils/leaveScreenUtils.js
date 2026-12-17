import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_SOURCE, STAFF_ROLE } from './constants';
import { LEAVE_KIND, LEAVE_PART, parseLeaveTitle, formatShortDateWithDow } from './leaveUtils';
import { addDays } from './paidLeaveUtils';
import { todayInJapan } from './resignation';
import { isNonWorkingDay } from './holidayUtils';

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
    return {
        upcoming: items.filter(i => i.date >= today).sort(byDate(1)),
        past: items.filter(i => i.date < today).sort(byDate(-1)),
    };
};

const partOrder = { [LEAVE_PART.FULL]: 0, [LEAVE_PART.AM]: 1, [LEAVE_PART.PM]: 2 };
/** 一覧の並び（dir = 1 で日付の昇順、-1 で降順。同じ日は終日・午前・午後） */
const byDate = (dir) => (a, b) => (a.date === b.date ? partOrder[a.part] - partOrder[b.part] : (a.date < b.date ? -dir : dir));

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

// ---------------------------------------------------------------------------
// 連続した休み（期間でまとめて入れる有給。docs/specs/paid-leave.md §12）
// ---------------------------------------------------------------------------

/** 期間でまとめて入れられる長さ（C8。DB の save_worker_leave_range と同じ） */
export const LEAVE_RANGE_MAX_DAYS = 31;

/** from から to までの日（両端を含む。from > to なら空） */
export const datesBetween = (from, to) => {
    const out = [];
    if (!from || !to || from > to) return out;
    for (let d = from; d <= to && out.length <= 400; d = addDays(d, 1)) out.push(d);
    return out;
};

/** 「12/24(水)〜12/29(月)」。同じ日なら 1 日分 */
export const formatLeaveRange = (from, to) => (
    !to || from === to ? formatShortDateWithDow(from) : `${formatShortDateWithDow(from)}〜${formatShortDateWithDow(to)}`
);

/**
 * 期間の入力の誤り（無ければ null）。並び・長さ（31 日まで）・作業員本人の日付の範囲（C8）。
 * @returns {string|null}
 */
export const rangeInputError = (from, to, today, unrestricted) => {
    if (!from || !to) return '始めの日と終わりの日を選んでください。';
    if (to < from) return '終わりの日は、始めの日と同じか後にしてください。';
    if (datesBetween(from, to).length > LEAVE_RANGE_MAX_DAYS) return `期間でまとめて入れられるのは ${LEAVE_RANGE_MAX_DAYS} 日までです。`;
    if (!unrestricted) {
        const { min, max } = leaveSelfDateRange(today);
        if (from < min || to > max) return `入れられるのは ${min} から ${max} までの日です。それ以外の日は事務所に連絡してください。`;
    }
    return null;
};

/** 期間の 1 日の扱い */
export const RANGE_DAY_STATE = {
    PAID: 'paid',         // 有給にする（チェックを外せる）
    HOLIDAY: 'holiday',   // 会社の休みのため外す（C2）
    EXISTING: 'existing', // もう休みが入っているため変えない（C3）
};

const dayOfWeek = (date) => {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/**
 * 期間の 1 日ずつの一覧（保存の前に見せる。C2・C3）。
 * @param {object} p
 * @param {string} p.from
 * @param {string} p.to
 * @param {Array<{ date: string, description?: string|null }>} p.holidays 会社カレンダー（CompanyHolidays）
 * @param {Array<{ id: number, date: string, title: string }>} p.rows 期間の有給・振休の行
 * @param {Array} p.requests 期間の有給の申請
 * @returns {Array<{ date: string, state: string, note: string|null }>}
 */
export const buildRangePreview = ({ from, to, holidays = [], rows = [], requests = [] }) => {
    const holidayByDate = new Map((holidays || []).map(h => [h.date, h]));
    return datesBetween(from, to).map(date => {
        const dayRows = (rows || []).filter(r => r.date === date);
        if (dayRows.length > 0) {
            const note = dayRows.map(r => {
                const req = parseLeaveTitle(r.title)?.kind === LEAVE_KIND.PAID ? requestForLeaveRow(r, requests) : null;
                return req ? `${r.title}・${LEAVE_ITEM_STATUS_LABEL[req.status]}` : r.title;
            }).join('、');
            return { date, state: RANGE_DAY_STATE.EXISTING, note };
        }
        if (isNonWorkingDay(dayOfWeek(date), holidayByDate.get(date))) return { date, state: RANGE_DAY_STATE.HOLIDAY, note: null };
        return { date, state: RANGE_DAY_STATE.PAID, note: null };
    });
};

/**
 * 保存する日と、残りと比べる日数（今日以後の日。C1・C8）。
 * @param {Array<{ date: string, state: string }>} preview
 * @param {Set<string>} excluded チェックを外した日
 * @param {string} today
 */
export const summarizeRangeSelection = (preview, excluded, today) => {
    const selected = (preview || [])
        .filter(d => d.state === RANGE_DAY_STATE.PAID && !(excluded && excluded.has(d.date)))
        .map(d => d.date);
    const future = selected.filter(d => d >= today);
    return { selected, futureCount: future.length, firstFuture: future[0] || null };
};

/**
 * 並んだ一覧を、同じまとめ番号が 2 件以上あるものだけ 1 つのまとまりにする（まとまりは最初の 1 件の位置に置く）。
 * @param {Array} list
 * @param {(x: any) => string|null} groupIdOf
 * @param {(x: any) => string} keyOf
 * @returns {Array<{ type: 'item', key: string, item: any } | { type: 'group', key: string, groupId: string, items: Array }>}
 */
export const groupEntries = (list, groupIdOf, keyOf) => {
    const counts = new Map();
    (list || []).forEach(x => {
        const g = groupIdOf(x);
        if (g) counts.set(g, (counts.get(g) || 0) + 1);
    });
    const out = [];
    const groups = new Map();
    (list || []).forEach(x => {
        const g = groupIdOf(x);
        if (g && counts.get(g) >= 2) {
            let entry = groups.get(g);
            if (!entry) {
                entry = { type: 'group', key: `group-${g}`, groupId: g, items: [] };
                groups.set(g, entry);
                out.push(entry);
            }
            entry.items.push(x);
        } else {
            out.push({ type: 'item', key: keyOf(x), item: x });
        }
    });
    return out;
};

/**
 * 「自分の休み」の一覧をまとまりにする（C7）。今日をまたぐまとまりは、最後の日が今日以後なら「これから」に置く。
 * @param {{ upcoming: Array, past: Array }} list buildLeaveList の戻り値
 * @param {string} today
 */
export const groupLeaveList = (list, today) => {
    const all = [...(list?.upcoming || []), ...(list?.past || [])];
    const gid = (i) => i.request?.group_id || null;
    const counts = new Map();
    const last = new Map();
    all.forEach(i => {
        const g = gid(i);
        if (!g) return;
        counts.set(g, (counts.get(g) || 0) + 1);
        if (!last.has(g) || i.date > last.get(g)) last.set(g, i.date);
    });
    const isUpcoming = (i) => {
        const g = gid(i);
        return g && counts.get(g) >= 2 ? last.get(g) >= today : i.date >= today;
    };
    const key = (i) => i.key;
    return {
        upcoming: groupEntries(all.filter(isUpcoming).sort(byDate(1)), gid, key),
        past: groupEntries(all.filter(i => !isUpcoming(i)).sort(byDate(-1)), gid, key),
    };
};

/**
 * まとまりの見出し: 期間・日数・状態ごとの日数（「承認待ち 2・承認済み 3」）。
 * @param {Array} items 1 日ずつの項目
 * @param {(x: any) => string} dateOf
 * @param {(x: any) => string} statusOf
 * @param {(x: any) => number} daysOf
 */
export const summarizeLeaveGroup = (items, dateOf, statusOf, daysOf) => {
    const dates = (items || []).map(dateOf).sort();
    const counts = new Map();
    (items || []).forEach(x => counts.set(statusOf(x), (counts.get(statusOf(x)) || 0) + Number(daysOf(x) || 0)));
    return {
        from: dates[0] || null,
        to: dates[dates.length - 1] || null,
        days: (items || []).reduce((n, x) => n + Number(daysOf(x) || 0), 0),
        counts,
    };
};

/** 状態ごとの日数を 1 行にする（並びは labels の順） */
export const formatGroupCounts = (counts, labels) => Object.keys(labels)
    .filter(s => counts.get(s))
    .map(s => `${labels[s]} ${counts.get(s)}`)
    .join('・');

/**
 * まとまりの承認待ちで使える残り（C5）。1 件ごとの available_days はほかの承認待ちを引いた値なので、
 * まとまりのほかの日の分を戻す。足りないかどうかは、どれか 1 件が足りないかと同じ。
 */
export const groupAvailableDays = (items) => {
    if (!items?.length) return 0;
    return Number(items[0].available_days) + items.slice(1).reduce((n, x) => n + Number(x.days), 0);
};

/** まとまりのうち、まだ取りやめられる日（作業員本人は承認待ちと明日以後の承認済み。C7） */
export const cancellableGroupItems = (items, today, unrestricted) => (items || []).filter(i => {
    const status = i.request?.status;
    if (status === PAID_LEAVE_REQUEST_STATUS.PENDING) return true;
    if (status !== PAID_LEAVE_REQUEST_STATUS.APPROVED) return false;
    return unrestricted || i.date > today;
});
