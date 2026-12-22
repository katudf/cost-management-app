/**
 * 作業員画面の「明日の現場」（docs/roadmap.md P2-4 / F-8）。配置表の行から、明日の予定と次の現場を決める。
 * 並び順は配置表と同じ（utils/scheduleDisplay.js の buildAssignmentLookup）。
 */
import { addDays, getDayOfWeek, toDateStr } from './dateUtils';
import { isActualHoliday, isNonWorkingDay } from './holidayUtils';
import { LEAVE_PART, parseLeaveTitle } from './leaveUtils';
import { buildAssignmentLookup } from './scheduleDisplay';

/** 明日に現場が無いとき、次の現場を何日先まで探すか（明日を含む日数） */
export const NEXT_ASSIGNMENT_DAYS = 14;

const parseDate = (dateStr) => new Date(`${dateStr}T00:00:00`);

/** 'YYYY-MM-DD' を days 日ずらす */
export const shiftDate = (dateStr, days) => toDateStr(addDays(parseDate(dateStr), days));

/** '12/23（水）' */
export const formatDayLabel = (dateStr) => {
    const d = parseDate(dateStr);
    return `${d.getMonth() + 1}/${d.getDate()}（${getDayOfWeek(d)}）`;
};

/**
 * その日に会社出発の時刻を出す行の id（無ければ null）。日報の会社出発と同じく、その日の最初の現場だけが対象。
 * 午前が休みの日や、先に現場以外の予定（会議・健診など）がある日は、朝の出発時刻が当てはまらないので出さない。
 * @param {{ id: number, projectId: number|null, title: string|null }[]} dayRows その日の配置（配置表の順）
 */
const departureRowId = (dayRows) => {
    const parts = dayRows.map(a => (a.projectId ? null : parseLeaveTitle(a.title)?.part ?? null));
    if (parts.some(part => part === LEAVE_PART.AM || part === LEAVE_PART.FULL)) return null;
    const first = dayRows.find((_, i) => parts[i] !== LEAVE_PART.PM);
    return first?.projectId ? first.id : null;
};

/**
 * @param {object} params
 * @param {string} params.tomorrow 'YYYY-MM-DD'
 * @param {number} params.workerId
 * @param {{ from: string, to: string, assignments: object[], holidays: object[], projects: object[] }} params.schedule 全員分の配置・会社の休日・現場
 * @param {{ id: number, name: string }[]} params.workers 配置表に出す作業員（一緒の人の名前に使う）
 * @returns {null | {
 *   tomorrow: { date: string, items: object[], isDayOff: boolean, event: string|null },
 *   next: { date: string, items: object[] } | null
 * }} 明日が schedule の期間に入っていなければ null（古いキャッシュを「予定なし」と見せないため）。
 *   next は、明日に現場が無いときだけ入る
 */
export function buildNextAssignment({ tomorrow, workerId, schedule, workers }) {
    if (!schedule || tomorrow < schedule.from || tomorrow > schedule.to) return null;
    const lookup = buildAssignmentLookup(schedule.assignments);
    const projectById = new Map((schedule.projects || []).map(p => [String(p.id), p]));
    const itemsOn = (date) => {
        const dayRows = lookup[`${workerId}_${date}`] || [];
        const departureId = departureRowId(dayRows);
        return dayRows.map(a => toItem(a, date, a.id === departureId));
    };
    const toItem = (a, date, hasDeparture) => {
        if (!a.projectId) return { key: String(a.id), kind: 'schedule', name: a.title || '予定' };
        const project = projectById.get(String(a.projectId));
        const mates = (workers || []).filter(w => String(w.id) !== String(workerId)
            && (lookup[`${w.id}_${date}`] || []).some(x => String(x.projectId) === String(a.projectId)));
        return {
            key: String(a.id),
            kind: 'site',
            name: project?.name || '（現場名不明）',
            departure: hasDeparture && project?.actual_departure_time ? String(project.actual_departure_time).slice(0, 5) : null,
            mates: mates.map(w => w.name),
        };
    };

    const holiday = (schedule.holidays || []).find(h => h.date === tomorrow);
    const items = itemsOn(tomorrow);
    let next = null;
    if (!items.some(i => i.kind === 'site')) {
        for (let date = shiftDate(tomorrow, 1); date <= schedule.to; date = shiftDate(date, 1)) {
            const sites = itemsOn(date).filter(i => i.kind === 'site');
            if (sites.length > 0) { next = { date, items: sites }; break; }
        }
    }
    return {
        tomorrow: {
            date: tomorrow,
            items,
            isDayOff: isNonWorkingDay(parseDate(tomorrow).getDay(), holiday),
            event: holiday && !isActualHoliday(holiday) ? holiday.description : null,
        },
        next,
    };
}
