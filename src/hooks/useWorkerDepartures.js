/**
 * 遠方の現場の出発時間（WorkerDailyDepartures）と、早出の条件まわりの DB 操作。
 * フックではなく関数をまとめたモジュール（useDailyReport.js と同じ形）。
 *
 * - 行は作業員×日付で 1 行。時間の列（travel_hours / early_ok_hours / early_unapproved_hours）は DB が求める。
 * - 書き込みは DB 関数だけ（作業員画面は save_daily_report の departure、管理画面は save_worker_departure）。
 * 設計: docs/specs/early-overtime-travel.md
 */
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';

// マイグレーション（20261130000000）の適用前はテーブルや関数が無い。その間は出発時間なしとして動かす
const isMissingTable = (error) => error?.code === '42P01' || error?.code === 'PGRST205';

/** 現場の一覧の出発時間（原価の「移動（早出）」の集計用） */
export async function fetchDeparturesByProjects(projectIds) {
    if (!supabase || !projectIds?.length) return [];
    const { data, error } = await fetchAllPages(() => supabase
        .from('WorkerDailyDepartures')
        .select('*')
        .in('project_id', projectIds)
        .order('date', { ascending: true })
        .order('worker_name', { ascending: true }));
    if (error) {
        if (isMissingTable(error)) return [];
        throw error;
    }
    return data || [];
}

/** 作業員の期間の出発時間（就労日報・作業員画面用） */
export async function fetchDeparturesForWorker(workerName, startDate, endDate) {
    if (!supabase || !workerName) return [];
    let query = supabase.from('WorkerDailyDepartures').select('*').eq('worker_name', workerName);
    if (startDate) query = query.gte('date', startDate);
    if (endDate) query = query.lte('date', endDate);
    const { data, error } = await query.order('date', { ascending: true });
    if (error) {
        if (isMissingTable(error)) return [];
        throw error;
    }
    return data || [];
}

/** 複数の作業員の期間の出発時間（集計 Excel 用） */
export async function fetchDeparturesInRange(startDate, endDate) {
    if (!supabase) return [];
    const { data, error } = await fetchAllPages(() => {
        let query = supabase.from('WorkerDailyDepartures').select('*');
        if (startDate) query = query.gte('date', startDate);
        if (endDate) query = query.lte('date', endDate);
        return query.order('date', { ascending: true }).order('worker_name', { ascending: true });
    });
    if (error) {
        if (isMissingTable(error)) return [];
        throw error;
    }
    return data || [];
}

/**
 * 作業員の期間の日報の、日ごとの現場①（いちばん早い開始時刻の現場）。管理画面の出発時間の修正で使う。
 * @returns {Promise<Object<string, {projectId: number, firstStart: string}>>} 日付 → 現場①
 */
export async function fetchWorkerFirstSites(workerName, startDate, endDate) {
    if (!supabase || !workerName) return {};
    const { data, error } = await supabase
        .from('TaskRecords')
        .select('date, project_id, start_time')
        .eq('worker_name', workerName)
        .gte('date', startDate)
        .lte('date', endDate)
        .not('start_time', 'is', null);
    if (error) throw error;
    const byDate = {};
    (data || []).forEach(r => {
        const start = String(r.start_time).slice(0, 5);
        const current = byDate[r.date];
        if (!current || start < current.firstStart) byDate[r.date] = { projectId: r.project_id, firstStart: start };
    });
    return byDate;
}

/**
 * 管理画面（事務）から出発時間を直す。departureTime が空なら消す。
 * @param {object} p
 * @param {string} p.workerName
 * @param {string} p.date               "YYYY-MM-DD"
 * @param {number|null} p.projectId     出発先（現場①）。消すときは null でよい
 * @param {string|null} p.departureTime "HH:MM"
 * @param {string|null} p.expectedUpdatedAt 画面が読んだ版（読んだときに行が無ければ null）
 * @returns {Promise<object|null>} 保存後の行（消したときは null）
 */
export async function saveWorkerDeparture({ workerName, date, projectId, departureTime, expectedUpdatedAt }) {
    const { data, error } = await supabase.rpc('save_worker_departure', {
        p_worker_name: workerName,
        p_date: date,
        p_project_id: projectId ?? null,
        p_departure_time: departureTime || null,
        p_expected_updated_at: expectedUpdatedAt ?? null,
    });
    if (error) throw error;
    return data ?? null;
}

/**
 * 現場の早出の条件を変えたあとの計算し直し。dryRun なら件数だけ返して何も変えない。
 * @returns {Promise<{from: string|null, records: number, departures: number, approvals_changed: number, approvals_kept: number}>}
 */
export async function recalcProjectEarlyOvertime(projectId, fromDate, dryRun) {
    const { data, error } = await supabase.rpc('recalc_project_early_overtime', {
        p_project_id: projectId,
        p_from_date: fromDate || null,
        p_dry_run: !!dryRun,
    });
    if (error) throw error;
    return data;
}
