import { splitRecordOvertime } from './workTimeUtils';

/**
 * 週報（PDF / Excel）の「作業手当」欄に出す、その日の残業の行と承認者名を作る。
 *
 * - 早出の行は出さない（新しい日報の様式。docs/specs/early-overtime-travel.md 決定 #15）。
 *   条件内の早出（承認不要）は備考の時間・人工にだけ入る。
 * - 「残業 X.XH」の X は、職長の承認が要る時間外の合計（終業後の残業 + 条件外の早出（作業・会社出発））。
 *   その現場のうち1つでも承認されていなければ「（未承認）」を付ける。
 * - 承認サインには、その日の承認済みの時間外を承認した職長名を出す。
 *
 * @param {object[]} dayRecords        その日の TaskRecords（overtime_hours / early_overtime_hours / project_id）
 * @param {string} date                'YYYY-MM-DD'
 * @param {object[]} overtimeApprovals OvertimeApprovals の行
 * @param {object[]} [dayDepartures]   その日の WorkerDailyDepartures の行（early_unapproved_hours / project_id）
 * @returns {{ lines: string[], approverName: string }}
 */
export function buildDayOvertimeLines(dayRecords, date, overtimeApprovals = [], dayDepartures = []) {
    const splits = [
        ...(dayRecords || []).map(r => ({ projectId: String(r.project_id), late: splitRecordOvertime(r).late })),
        ...(dayDepartures || []).map(d => ({ projectId: String(d.project_id), late: Math.max(0, Number(d.early_unapproved_hours) || 0) })),
    ];
    const late = Math.round(splits.reduce((sum, s) => sum + s.late, 0) * 100) / 100;

    const lines = [];
    let approverName = '';
    if (late > 0) {
        const lateProjectIds = [...new Set(splits.filter(s => s.late > 0).map(s => s.projectId))];
        const approvedFor = (pid) => (overtimeApprovals || []).find(a =>
            String(a.project_id) === pid && a.date === date && a.status === 'approved'
        );
        const hasUnapproved = lateProjectIds.some(pid => !approvedFor(pid));
        lines.push(`残業 ${late.toFixed(1)}H${hasUnapproved ? '（未承認）' : ''}`);

        const approvedRow = lateProjectIds.map(approvedFor).find(a => a?.approved_by);
        if (approvedRow) approverName = approvedRow.approved_by;
    }
    return { lines, approverName };
}
