// 就労日報（1 人 1 週分）の表示内容を組み立てる。
// 印刷用 HTML（pdfExportUtils.js）と PDF ダウンロード（WorkerReportPDF.jsx）で同じ中身を出すための共通処理。
// 返す文字列はすべてエスケープ前のプレーンテキスト。
import { calculateNinku, formatTimeDisplay, formatBreakChangeNote } from './workTimeUtils';
import { buildDayOvertimeLines } from './overtimeReportUtils';
import { getReportDayOffLabel, getReportHalfDayLeaveLabel, getReportSubstituteNotes } from './reportDayOffUtils';

const DAY_NAMES = ['(月)', '(火)', '(水)', '(木)', '(金)', '(土)', '(日)'];
const NO_TIME_SORT_KEY = '99:99';

/** 日ごとに、現場単位で時間帯と作業内容をまとめる（時間帯は開始時刻の昇順） */
const groupDayRecordsBySite = (dayRecords, projects) => {
    const projGroups = {};
    dayRecords.forEach(r => {
        const pid = r.ProjectTasks?.projectId || r.project_id;
        if (!projGroups[pid]) {
            const proj = projects.find(p => p.id === pid);
            projGroups[pid] = { projectId: pid, siteName: proj?.siteName || proj?.name || '不明な現場', slots: {} };
        }
        const taskName = r.ProjectTasks?.name || '不明な作業';
        const displayName = r.note ? `${taskName}(${r.note})` : taskName;
        // 時間帯ごとに作業内容をまとめる（時間未設定は空文字の時間帯）。Excel 出力と同じまとめ方
        const hasTime = r.start_time && r.end_time;
        const timeSlot = hasTime
            ? `${formatTimeDisplay(r.start_time)} 〜 ${formatTimeDisplay(r.end_time)}`
            : '';
        if (!projGroups[pid].slots[timeSlot]) {
            projGroups[pid].slots[timeSlot] = {
                timeSlot,
                // 時間未設定は最後に回す
                sortKey: hasTime ? `${formatTimeDisplay(r.start_time)}-${formatTimeDisplay(r.end_time)}` : NO_TIME_SORT_KEY,
                items: [],
            };
        }
        projGroups[pid].slots[timeSlot].items.push(displayName);
    });
    return Object.values(projGroups).map(group => ({
        projectId: group.projectId,
        siteName: group.siteName,
        sortedSlots: Object.values(group.slots)
            .map(s => ({ ...s, items: [...new Set(s.items)] }))
            .sort((a, b) => a.sortKey.localeCompare(b.sortKey)),
    }));
};

/** 作業手当欄（早出・残業と手当対象作業の行、承認サイン） */
const buildAllowanceCell = (dayRecords, d, overtimeApprovals, workAllowanceApprovals, dayDepartures = []) => {
    // 手当対象作業を作業項目ごとに集計
    const taskMap = {};
    dayRecords.forEach(r => {
        if (!r.work_allowance) return;
        const taskName = r.ProjectTasks?.name || '不明な作業';
        taskMap[taskName] = (taskMap[taskName] || 0) + Number(r.hours || 0);
    });
    // 対象工種がある現場のうち、承認されていない現場が1つでもあれば「未承認」
    const allowanceProjectIds = [...new Set(
        dayRecords.filter(r => r.work_allowance).map(r => String(r.project_id))
    )];
    const hasUnapprovedAllowance = allowanceProjectIds.some(pid =>
        !(workAllowanceApprovals || []).some(a =>
            String(a.project_id) === pid && a.date === d && a.status === 'approved'
        )
    );
    const allowanceLines = Object.entries(taskMap).map(([name, hours]) =>
        `${name} ${hours.toFixed(1)}h${hasUnapprovedAllowance ? '（未承認）' : ''}`
    );

    // 早出は出さず、職長の承認が要る時間外を「残業」として出す。承認サインは残業の承認者
    const overtime = buildDayOvertimeLines(dayRecords, d, overtimeApprovals, dayDepartures);
    const lines = [...overtime.lines, ...allowanceLines];
    let approverName = overtime.approverName;

    // 承認サインが未設定なら、作業手当の承認者名で補完する
    if (!approverName && allowanceProjectIds.length > 0) {
        const approvedAllowanceRow = (workAllowanceApprovals || []).find(a =>
            allowanceProjectIds.includes(String(a.project_id)) &&
            a.date === d && a.status === 'approved' && a.approved_by
        );
        if (approvedAllowanceRow) approverName = approvedAllowanceRow.approved_by;
    }
    return { lines, approverName: approverName || '' };
};

/** その日の実働（会社出発からの移動時間を含む） */
const sumDayHours = (dayRecords, dayDepartures) =>
    dayRecords.reduce((sum, r) => sum + Number(r.hours || 0), 0)
    + dayDepartures.reduce((sum, x) => sum + (Number(x.travel_hours) || 0), 0);

/**
 * 備考の日計の下に添える休憩変更（7 日分。無い日は空文字）。印刷・PDF・Excel で同じものを使う。
 * 作業していない日に出すと働いた日と紛らわしいので日計のある日だけ、
 * かつその日の作業時刻に効いた変更だけを出す（formatBreakChangeNote）。
 */
export const buildBreakNotes = ({ days, recordsData = [], departures = [], breakSettings = [] }) =>
    days.map(d => {
        const dayRecords = (recordsData || []).filter(r => r.date === d);
        const dayDepartures = (departures || []).filter(x => x.date === d);
        if (!(sumDayHours(dayRecords, dayDepartures) > 0)) return '';
        const setting = (breakSettings || []).find(x => x.date === d);
        return formatBreakChangeNote(setting?.break_durations, d, dayRecords);
    });

/** "06:00:00" → "6:00"（様式の見本と同じく、時の先頭の 0 を付けない） */
const formatDepartureTime = (time) => {
    const t = formatTimeDisplay(time);
    return t ? t.replace(/^0(\d)/, '$1') : '';
};

/**
 * 就労日報 1 人分の表示内容。
 * siteRows[g][i]（現場①〜③ × 7 日）は次のどれか:
 *   { kind: 'work',  siteName, timeLines, contentLines } — 作業実績。timeLines と contentLines は同じ時間帯で 1 行ずつ対応（時間が 1 つも無ければ timeLines は空）
 *   { kind: 'label', siteName, contentLines }            — 休日・有給・半日休などの区分
 *   { kind: 'empty' }
 * departureTimes[i] は現場①の「出発時間（早出の時のみ記入）」の欄（会社を出た時刻。無ければ空文字）。
 * 出発時間のある日は、出発先の現場を現場①に置く。
 * breakNotes[i] は備考の日計の下に添える休憩変更（例「休憩変更：10時なし・昼30分」）。日計の無い日・標準どおりの日は空文字。
 */
export const buildWorkerReportModel = ({
    workerName, days, recordsData, projects, subcontractorsData,
    companyHolidays = [], overtimeApprovals = [], workAllowanceApprovals = [], leaveAssignments = [],
    departures = [], breakSettings = [],
}) => {
    const recordsByDay = days.map(d => (recordsData || []).filter(r => r.date === d));
    const departuresByDay = days.map(d => (departures || []).filter(x => x.date === d));
    const sitesByDay = recordsByDay.map((dayRecords, i) => {
        const sites = groupDayRecordsBySite(dayRecords, projects || []);
        // 出発時間は現場①の欄にあるので、出発先の現場を先頭にする
        const dep = departuresByDay[i][0];
        if (!dep) return sites;
        const index = sites.findIndex(s => String(s.projectId) === String(dep.project_id));
        return index > 0 ? [sites[index], ...sites.slice(0, index), ...sites.slice(index + 1)] : sites;
    });

    const siteRows = [0, 1, 2].map(g => days.map((d, i) => {
        const sites = sitesByDay[i];
        const hasRecords = sites.length > 0;
        const group = sites[g];
        if (group) {
            const hasAnyTime = group.sortedSlots.some(s => s.timeSlot);
            const contentLines = group.sortedSlots.map(s => s.items.join('、'));
            // 現場欄が 3 つとも埋まっている日の半日休は、現場③の作業内容に添える
            if (g === 2) {
                const halfLabel = getReportHalfDayLeaveLabel(d, { hasRecords, leaveAssignments });
                if (halfLabel) {
                    const notes = getReportSubstituteNotes(d, { leaveAssignments, halfDayOnly: true });
                    contentLines.push(`【${[halfLabel, ...notes].join(' ')}】`);
                }
            }
            return {
                kind: 'work',
                siteName: group.siteName,
                timeLines: hasAnyTime ? group.sortedSlots.map(s => s.timeSlot) : [],
                contentLines,
            };
        }
        // 作業実績のない日は現場①に区分（有給 / 休日 など）、
        // 作業実績のある日の半日休（有給(午前) など）は最初の空いている現場欄に出す
        const label = g === 0
            ? getReportDayOffLabel(d, { hasRecords, leaveAssignments, companyHolidays })
            : (g === sites.length ? getReportHalfDayLeaveLabel(d, { hasRecords, leaveAssignments }) : null);
        if (label) {
            // 振休の振替元は作業内容の欄に出す（作業実績のある日は半日の振休だけ）
            const contentLines = getReportSubstituteNotes(d, { leaveAssignments, halfDayOnly: g > 0 });
            return { kind: 'label', siteName: label, contentLines };
        }
        return { kind: 'empty' };
    }));

    // 協力会社（3 社 × 7 日）
    const subcontractorRows = [0, 1, 2].map(c => days.map(d => {
        const sub = (subcontractorsData || []).filter(s => s.date === d)[c];
        return sub ? { name: sub.company_name || '', count: sub.worker_count ?? '' } : null;
    }));

    const allowance = days.map((d, i) => buildAllowanceCell(recordsByDay[i], d, overtimeApprovals, workAllowanceApprovals, departuresByDay[i]));

    // 現場①の出発時間（会社を出た時刻）
    const departureTimes = departuresByDay.map(list => (list[0] ? formatDepartureTime(list[0].departure_time) : ''));

    // 備考（日計 実働/人工）。会社出発からの移動時間も含める
    const dailyTotals = days.map((d, i) => {
        const dayTotal = sumDayHours(recordsByDay[i], departuresByDay[i]);
        return dayTotal > 0 ? `${dayTotal.toFixed(1)}h（${calculateNinku(dayTotal, d)}人工）` : '';
    });

    const breakNotes = buildBreakNotes({ days, recordsData, departures, breakSettings });

    return {
        workerName,
        reiwaYear: new Date(days[0]).getFullYear() - 2018,
        dayHeaders: days.map((d, i) => {
            const parts = d.split('-');
            return { date: `${parseInt(parts[1])}/${parseInt(parts[2])}`, dow: DAY_NAMES[i] };
        }),
        siteRows,
        departureTimes,
        subcontractorRows,
        allowance,
        dailyTotals,
        breakNotes,
    };
};

export const REPORT_FOOTNOTE_LINES = [
    '※作業手当時間欄：対象作業がある場合、作業内容と作業時間を記入しすること。',
    '　手当対象作業：ブラスト、ブラスト砂回収、吹付け、屋根吹付け（手元は無し）、金属溶射、塗膜剥離（吹付け含む）、サンダーケレン、早出・残業（残業予定時間を事前に報告のこと）',
    '※上長承認欄：上長承認が無い場合、支給対象外となる場合があります。',
];
