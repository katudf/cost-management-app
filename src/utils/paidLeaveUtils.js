/**
 * 有給管理の純粋関数（docs/specs/paid-leave.md §3.6〜3.8）。
 * 日付はすべて 'YYYY-MM-DD' の文字列で扱う（日本時間の暦日）。
 */
import { EMPLOYMENT_TYPE, PAID_LEAVE_BALANCE_STATE, PAID_LEAVE_REQUEST_STATUS } from './constants';
import { isResigned } from './resignation';
import { LEAVE_PART } from './leaveUtils';

/** 付与日数の表（労基法 39 条・労基則 24 条の 3）。列は勤続 0.5, 1.5, …, 6.5 年以上 */
export const GRANT_TABLE = {
    full: [10, 11, 12, 14, 16, 18, 20],
    4: [7, 8, 9, 10, 12, 13, 15],
    3: [5, 6, 6, 8, 9, 10, 11],
    2: [3, 4, 4, 5, 6, 6, 7],
    1: [1, 2, 2, 2, 3, 3, 3],
};

/** 付与の案を出す先の日数（付与日が今日から何日以内なら案を出すか） */
export const PROPOSAL_LOOKAHEAD_DAYS = 30;

const pad = (n) => String(n).padStart(2, '0');
const parse = (date) => {
    const [y, m, d] = String(date).slice(0, 10).split('-').map(Number);
    return { y, m, d };
};
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** n か月後の同じ日（その月にない日は月末にそろえる） */
export const addMonths = (date, months) => {
    const { y, m, d } = parse(date);
    const total = (y * 12 + (m - 1)) + months;
    const ny = Math.floor(total / 12);
    const nm = total % 12 + 1;
    return `${ny}-${pad(nm)}-${pad(Math.min(d, daysInMonth(ny, nm)))}`;
};

/** n 日後 */
export const addDays = (date, days) => {
    const { y, m, d } = parse(date);
    const t = new Date(Date.UTC(y, m - 1, d + days));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};

/** 有効期限の既定（付与日の 2 年後の前日。DB の save_paid_leave_grant と同じ） */
export const defaultExpiresOn = (grantDate) => addDays(addMonths(grantDate, 24), -1);

/** 年 5 日の期限（付与日の 1 年後の前日） */
export const obligationDeadline = (grantDate) => addDays(addMonths(grantDate, 12), -1);

/**
 * 付与の表のどの行を使うか。
 * 正社員・役員は通常の行。パートは週 30 時間以上か週 5 日以上なら通常、そうでなければ週の所定日数の行（比例付与）。
 * @returns {'full'|1|2|3|4|null} 決められないとき（雇用区分なし・週の日数なし）は null
 */
export const grantTier = (worker) => {
    const type = worker?.employment_type;
    if (type === EMPLOYMENT_TYPE.REGULAR || type === EMPLOYMENT_TYPE.OFFICER) return 'full';
    if (type !== EMPLOYMENT_TYPE.PART_TIME) return null;
    const hours = Number(worker.weekly_work_hours);
    const days = Number(worker.weekly_work_days);
    if (Number.isFinite(hours) && worker.weekly_work_hours !== null && worker.weekly_work_hours !== '' && hours >= 30) return 'full';
    if (!Number.isFinite(days) || worker.weekly_work_days === null || worker.weekly_work_days === '') return null;
    if (days >= 5) return 'full';
    const tier = Math.floor(days);
    return tier >= 1 ? tier : null;
};

/** 何回目の付与（0 = 勤続 0.5 年）で何日か */
export const grantDaysFor = (tier, index) => {
    const row = GRANT_TABLE[tier];
    if (!row) return 0;
    return row[Math.min(Math.max(index, 0), row.length - 1)];
};

/** 入社日から数えて index 回目（0 から）の付与日 */
export const scheduledGrantDate = (hireDate, index) => addMonths(hireDate, 6 + 12 * index);

/**
 * 付与の案（§3.8）。保存はせず、画面を開いたときに計算する。
 * - 有給の対象外・下請け・退職済みの社員は出さない
 * - 記録した付与（確定・外したのどちらも）の最後の付与日より後で、今日から lookahead 日以内に来る付与日を出す
 * - まだ付与の記録が 1 つもない人は、最新の付与日 1 つだけを出す（それより前は移行で入れる）
 * - 退職日が決まっている人には、退職日以後の付与日は出さない（使えないまま退職で消えるため）
 * @returns {{ proposals: Array<{ grantDate: string, days: number, index: number, tenureMonths: number, basis: object }>, problem: null|'hire_date'|'employment_type'|'weekly_days' }}
 */
export const buildGrantProposals = (worker, grants, today, lookahead = PROPOSAL_LOOKAHEAD_DAYS) => {
    const none = { proposals: [], problem: null };
    if (!worker || worker.subcontractor_id || worker.paid_leave_eligible === false) return none;
    if (isResigned(worker.resignation_date, new Date(`${today}T12:00:00+09:00`))) return none;
    if (!worker.hireDate) return { proposals: [], problem: 'hire_date' };
    if (!worker.employment_type) return { proposals: [], problem: 'employment_type' };
    const tier = grantTier(worker);
    if (!tier) return { proposals: [], problem: 'weekly_days' };

    const limit = addDays(today, lookahead);
    const own = (grants || []).filter(g => g.worker_id === worker.id);
    const recorded = new Set(own.map(g => String(g.grant_date).slice(0, 10)));
    const latest = own.reduce((max, g) => (String(g.grant_date) > max ? String(g.grant_date).slice(0, 10) : max), '');

    const resignationDate = String(worker.resignation_date ?? '').trim().slice(0, 10);
    const due = [];
    for (let index = 0; index < 100; index += 1) {
        const grantDate = scheduledGrantDate(worker.hireDate, index);
        if (grantDate > limit) break;
        if (latest && grantDate <= latest) continue;
        if (recorded.has(grantDate)) continue;
        if (resignationDate && grantDate >= resignationDate) break;
        due.push({
            grantDate,
            index,
            days: grantDaysFor(tier, index),
            tenureMonths: 6 + 12 * index,
            basis: {
                employment_type: worker.employment_type,
                weekly_work_days: worker.weekly_work_days ?? null,
                weekly_work_hours: worker.weekly_work_hours ?? null,
                tenure_months: 6 + 12 * index,
                tier: String(tier),
            },
        });
    }
    return { proposals: latest ? due : due.slice(-1), problem: null };
};

/**
 * 社員ごとの残日数のまとめ（get_paid_leave_balances の行から）。
 * @param {Array<{ worker_id: number, grant_date: string, expires_on: string, remaining_days: number|string, state: string }>} rows
 * @returns {Map<number, { remaining: number, nextExpiry: { date: string, days: number }|null, expired: number, resigned: number }>}
 */
export const summarizeBalances = (rows) => {
    const result = new Map();
    for (const row of rows || []) {
        const key = row.worker_id;
        if (!result.has(key)) result.set(key, { remaining: 0, nextExpiry: null, expired: 0, resigned: 0 });
        const s = result.get(key);
        const days = Number(row.remaining_days) || 0;
        if (row.state === PAID_LEAVE_BALANCE_STATE.ACTIVE) {
            s.remaining += days;
            if (days > 0 && (!s.nextExpiry || row.expires_on < s.nextExpiry.date)) {
                s.nextExpiry = { date: row.expires_on, days };
            } else if (days > 0 && s.nextExpiry && row.expires_on === s.nextExpiry.date) {
                s.nextExpiry = { date: row.expires_on, days: s.nextExpiry.days + days };
            }
        } else if (row.state === PAID_LEAVE_BALANCE_STATE.EXPIRED) {
            s.expired += days;
        } else if (row.state === PAID_LEAVE_BALANCE_STATE.RESIGNED) {
            s.resigned += days;
        }
    }
    return result;
};

/**
 * 年 5 日の対象を社員ごとにまとめる（get_paid_leave_obligations の行から）。
 * 付与の期間が重なる人は複数になるので、期限の早い順に並べる。
 * @returns {Map<number, Array<object>>}
 */
export const groupObligations = (rows) => {
    const result = new Map();
    for (const row of rows || []) {
        if (!result.has(row.worker_id)) result.set(row.worker_id, []);
        result.get(row.worker_id).push(row);
    }
    for (const list of result.values()) list.sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)));
    return result;
};

/** 0.5 日単位として正しい日数か（0 以上） */
export const isValidLeaveDays = (days) => Number.isFinite(days) && days >= 0 && days * 2 === Math.trunc(days * 2);

/** 0.5 日単位の日数の表示（10 → '10'、1.5 → '1.5'） */
export const formatDays = (days) => {
    const n = Number(days) || 0;
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
};

/** 時間帯の日数（終日 1・半日 0.5） */
export const paidLeavePartDays = (part) => (part === LEAVE_PART.FULL ? 1 : 0.5);

/**
 * 申請の承認の進み具合の文言（例: 「1/2 段目：鈴木 次郎の承認待ち」）
 * @param {{ status: string, current_step: number|null, steps: Array<{ step: number, approver_worker_id: number|null }> }} request
 * @param {Map<number, string>} names
 */
export const describeApprovalProgress = (request, names) => {
    if (request.status !== 'pending') return '';
    const step = (request.steps || []).find(s => s.step === request.current_step);
    const total = (request.steps || []).length;
    const who = step?.approver_worker_id ? (names?.get(step.approver_worker_id) || `社員 #${step.approver_worker_id}`) : '事務・管理者';
    return `${total > 1 ? `${request.current_step}/${total} 段目：` : ''}${who}の承認待ち`;
};

/** 本人が取り消せるか（承認済みで、取得日が今日より後） */
export const canSelfCancel = (request, today) => request.status === 'approved' && String(request.leave_date) > today;

/** 承認待ちの申請が残日数不足か（申請したときに足りなかった、または今の使える残りが足りない） */
export const isShortForApproval = (item) => !!item.insufficient_balance || Number(item.available_days) < Number(item.days);

/** 事前の申請を送れるか（日付あり・処理中でない・使える残りが分かっていれば足りる） */
export const canSubmitPaidLeaveRequest = ({ date, part, available, busy }) =>
    !busy && !!date && (available === null || available === undefined || available >= paidLeavePartDays(part));

/**
 * 日報の欄に出す却下の申請。同じ時間帯（どちらかが終日なら全部）に入れ直した、却下でない申請があるものは出さない
 * @param {Array<{ status: string, part: string }>} requests その日の申請
 */
export const visibleRejectedRequests = (requests) => (requests || []).filter(r => r.status === PAID_LEAVE_REQUEST_STATUS.REJECTED
    && !requests.some(o => o.status !== PAID_LEAVE_REQUEST_STATUS.REJECTED
        && (o.part === r.part || o.part === LEAVE_PART.FULL || r.part === LEAVE_PART.FULL)));

/** 時間帯 → 配置表の有給の title（有給 / 有給(午前) / 有給(午後)） */
export const paidLeaveTitle = (part) => (part === LEAVE_PART.FULL ? '有給' : `有給(${part === LEAVE_PART.AM ? '午前' : '午後'})`);

/**
 * 承認待ちの有給を、配置表のセル（`${workerId}_${date}`）ごとにまとめる（docs/specs/paid-leave.md §4.4）。
 * - byAssignment: 配置表の行がある申請（日報・配置表から入れた）。行の id → 申請
 * - ghosts: 行のない事前の申請。セルのキー → [{ key, title, tooltip }]（配置表には「有給（申請中）」として薄く重ねる）
 * @param {Array} requests 承認待ちの申請（steps つき）
 * @param {Map<number, string>} [names] 社員 ID → 名前（承認者の表示用）
 */
export const buildPendingLeaveLookup = (requests, names) => {
    const byAssignment = new Map();
    const ghosts = {};
    for (const r of requests || []) {
        if (r.status !== PAID_LEAVE_REQUEST_STATUS.PENDING) continue;
        const tooltip = `${paidLeaveTitle(r.part)}（申請中）：${describeApprovalProgress(r, names)}`;
        if (r.assignment_id) {
            byAssignment.set(r.assignment_id, { ...r, tooltip });
        } else {
            const key = `${r.worker_id}_${r.leave_date}`;
            (ghosts[key] ||= []).push({ key: `pending-${r.id}`, title: `${paidLeaveTitle(r.part)}（申請中）`, tooltip });
        }
    }
    return { byAssignment, ghosts };
};

/** 承認待ちの有給を配置表・工程表に重ねるときの見た目（薄く・点線） */
export const PENDING_LEAVE_STYLE = Object.freeze({ opacity: 0.55, outline: '1px dashed #475569', outlineOffset: '-1px' });

export const EMPTY_PENDING_LEAVE_LOOKUP = Object.freeze({ byAssignment: new Map(), ghosts: Object.freeze({}) });

/**
 * 承認の流れ（resolve_approval_chain の結果）を「承認者：鈴木 → 五郎」の形にする。最大 2 段（DB と同じ）。
 * 承認者がいなければ「承認者なし：事務・管理者が決めます」
 */
export const describePaidLeaveApprovers = (chain, names) => {
    const ids = (chain || []).slice().sort((a, b) => a.step - b.step).slice(0, 2).map(c => c.approver_worker_id).filter(Boolean);
    if (ids.length === 0) return '承認者なし：事務・管理者が決めます';
    return `承認者：${ids.map(id => names?.get(id) || `社員 #${id}`).join(' → ')}`;
};

/**
 * ホームに出す「年 5 日に届かない人」（docs/specs/paid-leave.md §4.5）。
 * 取得の期限まで months か月を切った付与の期間で、まだ足りない人。期限の近い順。
 * get_paid_leave_obligations() は今の期間（期限が今日以後）しか返さないので、期限を過ぎた期間は出ない
 * @param {Array<{ worker_id:number, grant_date:string, deadline:string, taken_days:number, shortfall_days:number }>} rows get_paid_leave_obligations()
 * @param {string} today 'YYYY-MM-DD'
 * @param {number} months system_settings.paid_leave_obligation_alert_months
 * @param {Map<number, string>} [names]
 */
export const collectObligationAlerts = (rows, today, months, names) => {
    const limit = addMonths(today, Number(months) || 0);
    return (rows || [])
        .filter(r => Number(r.shortfall_days) > 0 && String(r.deadline) <= limit)
        .map(r => ({
            workerId: r.worker_id,
            workerName: names?.get(r.worker_id) || `社員 #${r.worker_id}`,
            deadline: String(r.deadline),
            takenDays: Number(r.taken_days) || 0,
            shortfallDays: Number(r.shortfall_days) || 0,
        }))
        .sort((a, b) => a.deadline.localeCompare(b.deadline) || a.workerName.localeCompare(b.workerName, 'ja'));
};
