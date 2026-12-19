import { isResigned } from './resignation';
import { WORKER_TYPE } from './constants';
import { isNonWorkingDay } from './holidayUtils';
import { parseLeaveTitle, LEAVE_PART } from './leaveUtils';

/**
 * 日報の未提出者一覧（ロードマップ P1-6 / F-7）の判定ロジック。
 *
 * 配置表（Assignments）で現場に配置されているのに、その日の日報（TaskRecords）が
 * 1件も無い作業員を「未提出」とする。データの取得は hooks/useUnsubmittedReports.js が行う。
 */

/** 期間指定の上限（日数）。取得件数が増えすぎないようにする */
export const UNSUBMITTED_MAX_RANGE_DAYS = 31;

/** 終日の休みとして扱う配置表のスケジュール種別（有給・振休の終日と「休み」）。この日は日報を求めない */
const FULL_DAY_OFF_TITLES = ['休み'];

/**
 * 配置表の「現場なし」行の title が終日の休みか。
 * 半日休（有給(午前) など）は残り半日を現場で働くので、日報を求める。
 * @param {string|null|undefined} title
 */
export const isFullDayOffTitle = (title) => {
    if (FULL_DAY_OFF_TITLES.includes(title)) return true;
    return parseLeaveTitle(title)?.part === LEAVE_PART.FULL;
};

/** 'YYYY-MM-DD' を n 日ずらす（タイムゾーンの影響を受けないよう UTC で計算する） */
export const shiftDateStr = (dateStr, n) => {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + n));
    return dt.toISOString().slice(0, 10);
};

/** from〜to（両端を含む）の日付の配列。from > to なら空 */
export const listDates = (from, to) => {
    const dates = [];
    if (!from || !to || from > to) return dates;
    for (let d = from; d <= to; d = shiftDateStr(d, 1)) dates.push(d);
    return dates;
};

/** 'YYYY-MM-DD' の曜日（0=日曜） */
const dayOfWeek = (dateStr) => {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/**
 * 期間の入力を正す。日付が逆なら入れ替え、maxDate より後は maxDate に詰め、
 * 上限日数を超える分は開始日側を詰める。
 * @param {string} from
 * @param {string} to
 * @param {string} [maxDate] 選べる最後の日 'YYYY-MM-DD'（未提出の判定では前日）
 * @returns {{ from: string, to: string }}
 */
export const normalizeRange = (from, to, maxDate) => {
    let start = from;
    let end = to;
    if (start && end && start > end) [start, end] = [end, start];
    if (maxDate) {
        if (end && end > maxDate) end = maxDate;
        if (start && start > maxDate) start = maxDate;
    }
    if (start && end) {
        const minStart = shiftDateStr(end, -(UNSUBMITTED_MAX_RANGE_DAYS - 1));
        if (start < minStart) start = minStart;
    }
    return { from: start, to: end };
};

/**
 * 未提出の一覧を作る。
 *
 * 判定（作業員 × 日付ごと）:
 *   1. 当日と未来の日付（today 以降）は対象外。当日の日報は翌日から未提出として扱う
 *   2. その日に現場（projectId のある行）へ配置されていなければ対象外
 *   3. 同じ日に終日の休み（有給・振休の終日、または「休み」）が配置表にあれば対象外
 *   4. その日の日報が現場を問わず1件でもあれば提出済み。無ければ未提出
 * 会社の休日・日曜でも、現場に配置されていれば休日出勤として日報を求める（isHoliday で印を付ける）。
 * 退職者（isResigned）は includeResigned が true のときだけ含める。
 *
 * @param {object} params
 * @param {string[]} params.dates 対象日 'YYYY-MM-DD'
 * @param {Array<{id: number, name: string, resignation_date?: string|null}>} params.workers 対象の作業員（社員）
 * @param {Array<{workerId: number|null, projectId: number|null, date: string, title?: string|null}>} params.assignments 期間内の配置
 * @param {Array<{worker_name: string, date: string}>} params.taskRecords 期間内の日報（行ごと）
 * @param {Array<{date: string, description?: string|null}>} [params.companyHolidays]
 * @param {Map<number, string>|Record<number, string>} [params.projectNames] 現場ID → 表示名
 * @param {boolean} [params.includeResigned=false]
 * @param {string} params.today 日本時間の今日 'YYYY-MM-DD'（必須。これより前の日だけを判定する）
 * @param {Date} [params.now] 退職判定の基準時刻（テスト用）
 * @returns {Array<{ date: string, workerId: number, workerName: string, resigned: boolean, isHoliday: boolean, projectIds: number[], projectNames: string[], halfDayLeave: string|null }>}
 *          日付の新しい順、同じ日は workers の並び順
 */
export const buildUnsubmittedList = ({
    dates,
    workers,
    assignments,
    taskRecords,
    companyHolidays = [],
    projectNames = {},
    includeResigned = false,
    today,
    now = new Date(),
}) => {
    if (!today) throw new Error('buildUnsubmittedList: today は必須です');
    const nameOf = (id) => (projectNames instanceof Map ? projectNames.get(id) : projectNames[id]) || `現場ID ${id}`;

    const reported = new Set((taskRecords || []).map(r => `${r.worker_name}|${String(r.date).slice(0, 10)}`));
    const holidayByDate = new Map((companyHolidays || []).map(h => [String(h.date).slice(0, 10), h]));

    // workerId|date → { projectIds:Set, fullDayOff:boolean, halfTitles:[] }
    const byKey = new Map();
    for (const a of assignments || []) {
        if (a?.workerId == null || !a.date) continue;
        const key = `${a.workerId}|${String(a.date).slice(0, 10)}`;
        if (!byKey.has(key)) byKey.set(key, { projectIds: new Set(), fullDayOff: false, halfTitles: [] });
        const entry = byKey.get(key);
        if (a.projectId != null) {
            entry.projectIds.add(a.projectId);
        } else if (isFullDayOffTitle(a.title)) {
            entry.fullDayOff = true;
        } else if (parseLeaveTitle(a.title)) {
            entry.halfTitles.push(a.title);
        }
    }

    // 日報を出す人だけを対象にする。事務（作業員画面で入力する人に選べない）と下請け会社の配置行は除く
    // （作業員画面の selectableWorkersOf と同じ条件。退職者は切り替えで出す）
    // 従業員画面で「日報を出さない」にした人（役員など）も除く
    const targetWorkers = (workers || []).filter(w => w?.name
        && w.worker_type !== WORKER_TYPE.OFFICE
        && !w.subcontractor_id
        && !w.exclude_from_daily_report
        && (includeResigned || !isResigned(w.resignation_date, now)));
    const sortedDates = [...(dates || [])].filter(d => d < today).sort().reverse();

    const result = [];
    for (const date of sortedDates) {
        const isHoliday = isNonWorkingDay(dayOfWeek(date), holidayByDate.get(date));
        for (const w of targetWorkers) {
            const entry = byKey.get(`${w.id}|${date}`);
            if (!entry || entry.projectIds.size === 0 || entry.fullDayOff) continue;
            if (reported.has(`${w.name}|${date}`)) continue;
            const projectIds = [...entry.projectIds];
            result.push({
                date,
                workerId: w.id,
                workerName: w.name,
                resigned: isResigned(w.resignation_date, now),
                isHoliday,
                projectIds,
                projectNames: projectIds.map(nameOf),
                halfDayLeave: entry.halfTitles.length ? [...new Set(entry.halfTitles)].join('・') : null,
            });
        }
    }
    return result;
};
