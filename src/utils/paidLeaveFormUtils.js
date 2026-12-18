import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_DECISION } from './constants';
import { LEAVE_PART, LEAVE_AM_END, LEAVE_PM_START, formatShortDateWithDow } from './leaveUtils';
import { isNonWorkingDay } from './holidayUtils';
import { getSeasonConfig, minutesToTime } from './workTimeUtils';
import { todayInJapan } from './resignation';
import { describeRequestOrigin, datesBetween } from './leaveScreenUtils';

/**
 * 有給の申請書（年次有給休暇取得申請書）の中身を、システムの申請から組み立てる（docs/specs/paid-leave.md §13）。
 * PDF の部品（src/PaidLeaveRequestPDF.jsx）は、ここで作った form をそのまま印字する。
 */

/** 取得日の行（様式の ①②③） */
export const LEAVE_FORM_LINE = { SINGLE: 1, RANGE: 2, TIME: 3 };

/** 始業（就業規則。workTimeUtils の季節の設定と同じ 8:00） */
const leaveDayStart = (date) => minutesToTime(getSeasonConfig(date).scheduledStart);
/** 終業（その日の季節。夏季 17:30、冬季 17:00） */
const leaveDayEnd = (date) => minutesToTime(getSeasonConfig(date).scheduledEnd);

/** 承認欄の見出しの既定（右の枠から 1 段目・2 段目。R2） */
export const LEAVE_FORM_DEFAULT_TITLES = ['課長', '部長'];

const ACTIVE = [PAID_LEAVE_REQUEST_STATUS.PENDING, PAID_LEAVE_REQUEST_STATUS.APPROVED];

/** 申請書を出せる申請か（承認待ちと承認済みだけ。R5） */
export const isLeaveFormPrintable = (request) => ACTIVE.includes(request?.status);

const byDateThenId = (a, b) => (a.leave_date === b.leave_date ? a.id - b.id : (a.leave_date < b.leave_date ? -1 : 1));

/**
 * 申請を申請書 1 枚ずつの単位に分ける（期間でまとめた申請は 1 枚。R3）。出せない状態の申請は除く。
 * @param {Array} requests paid_leave_requests（承認の流れ steps つき）
 * @returns {Array<Array>} 1 枚ずつの申請（取得日の順）。並びは最初の取得日の順
 */
export const leaveFormUnits = (requests) => {
    const units = new Map();
    (requests || []).filter(isLeaveFormPrintable).slice().sort(byDateThenId).forEach(r => {
        const key = r.group_id ? `group-${r.group_id}` : `request-${r.id}`;
        if (!units.has(key)) units.set(key, []);
        units.get(key).push(r);
    });
    return [...units.values()];
};

/** その申請が入っている 1 枚（同じまとめ番号の申請をまとめる） */
export const leaveFormUnitOf = (request, requests) => (
    request?.group_id
        ? (requests || []).filter(r => r.group_id === request.group_id && isLeaveFormPrintable(r)).sort(byDateThenId)
        : [request]
);

/** 所属: 親の部署から並べる（例「工事部 第1課」）。無ければ '' */
export const departmentPath = (departmentId, departments) => {
    const byId = new Map((departments || []).map(d => [d.id, d]));
    const names = [];
    const seen = new Set();
    let d = byId.get(departmentId);
    while (d && !seen.has(d.id)) {
        seen.add(d.id);
        names.unshift(d.name);
        d = d.parent_id ? byId.get(d.parent_id) : null;
    }
    return names.join(' ');
};

/**
 * 承認者の役職名。申請者の部署から親へたどり、その承認者が部署長をしている最初の部署の役職名（承認の流れと同じたどり方）。
 * たどって見つからなければ、部署長をしている部署の役職名。どれも無ければ fallback。
 */
export const approverTitle = (workerId, departments, fallback, applicantDepartmentId = null) => {
    if (!workerId) return fallback;
    const byId = new Map((departments || []).map(d => [d.id, d]));
    const seen = new Set();
    let d = byId.get(applicantDepartmentId);
    while (d && !seen.has(d.id)) {
        seen.add(d.id);
        if (d.head_worker_id === workerId) return d.head_title?.trim() || fallback;
        d = d.parent_id ? byId.get(d.parent_id) : null;
    }
    const heads = (departments || []).filter(d2 => d2.head_worker_id === workerId && d2.head_title?.trim());
    const active = heads.find(d => d.is_active !== false) || heads[0];
    return active ? active.head_title.trim() : fallback;
};

/** 印鑑に入れる字数の上限（これより長い名前は先頭だけ） */
export const STAMP_MAX_CHARS = 4;

/** 印鑑に入れる名前: 姓（名前の最初の空白まで）。空白が無ければ名前のまま。長ければ先頭 STAMP_MAX_CHARS 字 */
export const stampName = (name) => {
    const surname = String(name || '').trim().split(/[\s\u3000]+/)[0] || '';
    return [...surname].slice(0, STAMP_MAX_CHARS).join('');
};

/**
 * 承認欄（右の枠から 1 段目・2 段目）。1 枚のすべての日が承認した段だけ、印鑑風に押す（R2・R5。日付は入れない）。
 * @returns {Array<{ title: string, stamp: { name: string, proxy: boolean }|null }>} [0] が右の枠（1 段目）。
 *   stamp.name は印鑑の字（姓。事務所が代わりに決めて名前が分からなければ「事務所」）、proxy は代理承認
 */
export const buildLeaveFormApprovals = (unit, { departments, deciderNames, workerNames, applicants }) => {
    const first = unit[0];
    const applicantDepartmentId = applicants?.get(first.id)?.department_id ?? null;
    const steps = (first?.steps || []).slice().sort((a, b) => a.step - b.step);
    const count = Math.max(steps.length, LEAVE_FORM_DEFAULT_TITLES.length);
    const out = [];
    for (let i = 0; i < count && i < LEAVE_FORM_DEFAULT_TITLES.length; i += 1) {
        const step = steps[i];
        const title = approverTitle(step?.approver_worker_id, departments, LEAVE_FORM_DEFAULT_TITLES[i], applicantDepartmentId);
        if (!step) {
            out.push({ title, stamp: null });
            continue;
        }
        const decided = unit.map(r => ({ request: r, step: (r.steps || []).find(s => s.step === step.step) }));
        const allApproved = decided.every(d => d.step?.decision === PAID_LEAVE_DECISION.APPROVED);
        if (!allApproved) {
            out.push({ title, stamp: null });
            continue;
        }
        // 名前・代理かどうかは、まとまりの中で最後に決めた日の段で決める（日によって決めた人が違うことがある）
        const latest = decided.reduce((a, b) => ((b.step.decided_at || '') > (a.step.decided_at || '') ? b : a));
        const name = deciderNames?.get(`${latest.request.id}|${step.step}`)
            || workerNames?.get(latest.step.decided_by_worker_id) || '';
        // 承認者なし・承認者以外（事務・管理者）が決めた段は代理承認
        const proxy = !latest.step.approver_worker_id || latest.step.decided_by_worker_id !== latest.step.approver_worker_id;
        out.push({ title, stamp: { name: stampName(name) || (proxy ? '事務所' : ''), proxy } });
    }
    return out;
};

/**
 * 期間でまとめた申請の注記（「有給 4 日。12/27(日)・12/28(月) は会社の休み、12/25(金) は出勤」。R3）
 * @param {string[]} dates 有給の日（昇順）
 * @param {Array<{ date: string, description?: string|null }>} holidays
 */
export const rangeLeaveNote = (dates, holidays) => {
    const holidayByDate = new Map((holidays || []).map(h => [h.date, h]));
    const taken = new Set(dates);
    const off = [];
    const work = [];
    datesBetween(dates[0], dates[dates.length - 1]).filter(d => !taken.has(d)).forEach(d => {
        const [y, m, day] = d.split('-').map(Number);
        const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
        (isNonWorkingDay(dow, holidayByDate.get(d)) ? off : work).push(formatShortDateWithDow(d));
    });
    const parts = [];
    if (off.length) parts.push(`${off.join('・')} は会社の休み`);
    if (work.length) parts.push(`${work.join('・')} は出勤`);
    return `有給 ${dates.length} 日${parts.length ? `。${parts.join('、')}` : ''}`;
};

/**
 * 申請書 1 枚の中身。
 * @param {Array} unit leaveFormUnits の 1 つ（取得日の順）
 * @param {object} ctx
 * @param {Map<number, { worker_name: string, department_id: number|null }>} ctx.applicants 申請ごとの申請者（get_paid_leave_form_data）
 * @param {Map<string, string>} ctx.deciderNames 「申請 ID|段」→ 決めた人の名前
 * @param {Map<number, string>} [ctx.workerNames] 社員の名前（決めた人の名前が無いとき）
 * @param {Array} ctx.departments
 * @param {Array} [ctx.holidays] 会社カレンダー（期間の注記）
 * @param {string|null} [ctx.appliedOn] 申請日を変えたとき（R7）。無ければ申請を入れた日
 * @param {string} ctx.printedOn 印刷する日（日本時間）
 */
export const buildLeaveForm = (unit, ctx) => {
    const first = unit[0];
    const last = unit[unit.length - 1];
    const applicant = ctx.applicants?.get(first.id) || {};
    const createdOn = unit.map(r => r.created_at).filter(Boolean).sort()[0];
    const defaultAppliedOn = createdOn ? todayInJapan(new Date(createdOn)) : null;
    const origin = describeRequestOrigin({ ...first, created_at: createdOn });

    let line;
    let note = null;
    if (unit.length >= 2) {
        line = { type: LEAVE_FORM_LINE.RANGE, date: first.leave_date, to: last.leave_date };
        note = rangeLeaveNote(unit.map(r => r.leave_date), ctx.holidays);
    } else if (first.part === LEAVE_PART.FULL) {
        line = { type: LEAVE_FORM_LINE.SINGLE, date: first.leave_date };
    } else {
        const am = first.part === LEAVE_PART.AM;
        line = {
            type: LEAVE_FORM_LINE.TIME,
            date: first.leave_date,
            startTime: am ? leaveDayStart(first.leave_date) : LEAVE_PM_START,
            endTime: am ? LEAVE_AM_END : leaveDayEnd(first.leave_date),
        };
    }

    return {
        key: unit.map(r => r.id).join('-'),
        workerName: applicant.worker_name || '',
        departmentPath: departmentPath(applicant.department_id, ctx.departments),
        appliedOn: ctx.appliedOn || defaultAppliedOn,
        defaultAppliedOn,
        late: origin.timing !== '事前',
        proxyName: origin.proxy ? (first.requested_by_name || '事務所') : null,
        line,
        note,
        reason: unit.map(r => r.reason).find(r => r && r.trim())?.trim() || '',
        approvals: buildLeaveFormApprovals(unit, ctx),
        pending: unit.some(r => r.status === PAID_LEAVE_REQUEST_STATUS.PENDING),
        printedOn: ctx.printedOn,
    };
};

const DOW = ['日', '月', '火', '水', '木', '金', '土'];

/** 様式の書き方の日付の部品 { y, m, d, dow }（曜日は「木」など） */
export const formDateParts = (date) => {
    if (!date) return { y: '', m: '', d: '', dow: '' };
    const [y, m, d] = date.split('-').map(Number);
    return { y: String(y), m: String(m), d: String(d), dow: DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] };
};

/** 様式の書き方の時刻の部品 { h, mi }（「8」「00」） */
export const formTimeParts = (time) => {
    if (!time) return { h: '', mi: '' };
    const [h, mi] = time.split(':');
    return { h: String(Number(h)), mi };
};
