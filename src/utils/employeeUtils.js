import { EMPLOYMENT_TYPE } from './constants';

/**
 * 社員マスタ（Workers の雇用区分・担当者とのつながり）の純粋関数。docs/specs/employee-master.md
 */

const toNumberOrNull = (value) => {
    if (value === '' || value === null || value === undefined) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
};

/**
 * 雇用区分の入力を保存用の値に直し、DB の制約と同じ規則で確かめる。
 * @param {{ employment_type?: string|null, weekly_work_days?: any, weekly_work_hours?: any,
 *           paid_leave_eligible?: boolean, on_leave_of_absence?: boolean }} form
 * @returns {{ values: object, error: string|null }}
 */
export const normalizeEmployment = (form) => {
    const employmentType = form?.employment_type || null;
    const days = toNumberOrNull(form?.weekly_work_days);
    const hours = toNumberOrNull(form?.weekly_work_hours);
    const values = {
        employment_type: employmentType,
        weekly_work_days: days,
        weekly_work_hours: hours,
        paid_leave_eligible: form?.paid_leave_eligible !== false,
        on_leave_of_absence: form?.on_leave_of_absence === true,
    };
    if (employmentType && !Object.values(EMPLOYMENT_TYPE).includes(employmentType)) {
        return { values, error: '雇用区分が正しくありません。' };
    }
    if (Number.isNaN(days) || (days !== null && (days <= 0 || days > 7))) {
        return { values, error: '週の所定労働日数は 0 より大きく 7 以下で入れてください。' };
    }
    if (Number.isNaN(hours) || (hours !== null && (hours <= 0 || hours > 168))) {
        return { values, error: '週の所定労働時間は 0 より大きく 168 以下で入れてください。' };
    }
    if (employmentType === EMPLOYMENT_TYPE.PART_TIME && days === null) {
        return { values, error: 'パート・アルバイトは週の所定労働日数を入れてください（有給の日数の計算に使います）。' };
    }
    return { values, error: null };
};

/**
 * 雇用区分を選び直したときの「有給の対象」の既定値。役員は対象外、それ以外は対象。
 * @param {string|null} employmentType
 */
export const defaultPaidLeaveEligible = (employmentType) => employmentType !== EMPLOYMENT_TYPE.OFFICER;

const normalizeName = (name) => (name || '').replace(/[\s　]+/g, '');

/**
 * 担当者（office_staff）につなぐ社員の候補を、確からしい順に返す。
 * 1. 同じログイン（auth_user_id が同じ）の作業員
 * 2. 名前が同じ（空白を除いて比べる）作業員
 * 退職者・下請けの作業員・ほかの担当者にもうつながっている社員は出さない。
 * @param {{ id: number, name: string, auth_user_id?: string|null }} staff
 * @param {Array<{ id: number, name: string, auth_user_id?: string|null, resignation_date?: string|null, subcontractor_id?: number|null }>} workers
 * @param {Set<number>} linkedWorkerIds ほかの担当者につながっている社員の id
 * @returns {Array<{ worker: object, reason: 'login'|'name' }>}
 */
export const suggestWorkersForStaff = (staff, workers, linkedWorkerIds = new Set()) => {
    const pool = (workers || []).filter(w =>
        !w.resignation_date && !w.subcontractor_id && !linkedWorkerIds.has(w.id));
    const result = [];
    const seen = new Set();
    if (staff?.auth_user_id) {
        for (const w of pool) {
            if (w.auth_user_id && w.auth_user_id === staff.auth_user_id) {
                result.push({ worker: w, reason: 'login' });
                seen.add(w.id);
            }
        }
    }
    const staffName = normalizeName(staff?.name);
    if (staffName) {
        for (const w of pool) {
            if (!seen.has(w.id) && normalizeName(w.name) === staffName) {
                result.push({ worker: w, reason: 'name' });
                seen.add(w.id);
            }
        }
    }
    return result;
};
