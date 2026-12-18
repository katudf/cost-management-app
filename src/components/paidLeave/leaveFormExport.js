import { fetchPaidLeaveFormData, fetchPaidLeaveRequests, fetchWorkerNameMap } from '../../hooks/usePaidLeave';
import { fetchDepartments } from '../../hooks/useOrganization';
import { fetchCompanyHolidays } from '../../hooks/useCompanyHolidays';
import { buildLeaveForm, leaveFormUnits } from '../../utils/paidLeaveFormUtils';
import { todayInJapan } from '../../utils/resignation';
import { loadChunk } from '../../utils/chunkLoad';

/**
 * 期間でまとめた申請は、画面が読み込んだ期間の外の日も含めて、まとまりの全部の日を取り直す
 * （休み画面は過去 60 日、有給タブは 400 日前からしか読まないため、境目をまたぐまとまりの日が抜ける）。
 */
async function completeGroupUnits(units) {
    const completed = await Promise.all(units.map(async unit => {
        const groupId = unit[0]?.group_id;
        if (!groupId) return unit;
        // 取り直して出せる日が残っていなければ（その間に取り消されたなど）、その 1 枚は出さない
        return leaveFormUnits(await fetchPaidLeaveRequests({ groupId }))[0] || [];
    }));
    return completed.filter(unit => unit.length > 0);
}

/**
 * 申請書（docs/specs/paid-leave.md §13）の PDF を作って、先に開いた窓に出す。
 * @param {Array<Array>} units leaveFormUnits の 1 枚ずつの申請（承認の流れ steps つき）
 * @param {{ appliedOn?: string|null }} options appliedOn: 申請日を変えたとき（1 枚だけのとき。R7）
 * @param {Window|null} previewWindow openPdfPreviewWindow で先に開いた窓
 * @returns {Promise<number>} 出した枚数
 */
export async function exportLeaveForms(givenUnits, { appliedOn = null } = {}, previewWindow = null) {
    const units = await completeGroupUnits(givenUnits);
    const all = units.flat();
    if (all.length === 0) throw new Error('出せる申請書がありません');
    const dates = all.map(r => r.leave_date).sort();
    const [rows, departments, workerNames, holidays] = await Promise.all([
        fetchPaidLeaveFormData(all.map(r => r.id)),
        fetchDepartments(),
        fetchWorkerNameMap(),
        fetchCompanyHolidays({ from: dates[0], to: dates[dates.length - 1] }),
    ]);
    const applicants = new Map();
    const deciderNames = new Map();
    rows.forEach(row => {
        applicants.set(row.request_id, { worker_name: row.worker_name, department_id: row.department_id });
        if (row.decided_by_name) deciderNames.set(`${row.request_id}|${row.step}`, row.decided_by_name);
    });
    const printedOn = todayInJapan();
    const forms = units
        .filter(unit => applicants.has(unit[0].id))
        .map(unit => buildLeaveForm(unit, { applicants, deciderNames, workerNames, departments, holidays, appliedOn, printedOn }));
    if (forms.length === 0) throw new Error('出せる申請書がありません');
    const { downloadPaidLeaveRequestPDF } = await loadChunk(() => import('../../PaidLeaveRequestPDF'));
    await downloadPaidLeaveRequestPDF(forms, previewWindow);
    return forms.length;
}
