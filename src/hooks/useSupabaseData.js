import { useState, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { PROJECT_STATUS } from '../utils/constants';
import { getSiteManagerSlots, toSiteManagerColumns } from '../utils/siteManagers';
import { fetchHourlyWage, DEFAULT_HOURLY_WAGE } from './useSystemSettings';
import { fetchDeparturesByProjects } from './useWorkerDepartures';
import { errorReason } from '../utils/errorMessage';

// マイグレーション（20261112000000）の適用前は契約テーブルが無い（42P01）。その間は契約なし（全記録を常用）として動かす。
const isMissingTable = (error) => error?.code === '42P01' || error?.code === 'PGRST205';

// 工事基本設定の早出の条件（docs/specs/early-overtime-travel.md）
const projectEarlyFields = (p) => ({
    site_address: p.site_address || '',
    site_distance_km: p.site_distance_km ?? null,
    travel_minutes: p.travel_minutes ?? null,
    work_start_allowed_time: p.work_start_allowed_time ? String(p.work_start_allowed_time).slice(0, 5) : null,
    // 実際の出発時間（NULL なら出発の目安どおり）
    actual_departure_time: p.actual_departure_time ? String(p.actual_departure_time).slice(0, 5) : null,
});

// 工事の一覧用の項目（明細を読んでいなくても分かるもの）
const mapProjectRow = (p) => ({
    id: p.id,
    order: p.order,
    siteName: (p.name && p.name.startsWith('__NEW_PROJECT__')) ? '' : (p.name || '無題'),
    short_name: p.short_name || '',
    project_code: p.project_code || '',
    status: p.status || PROJECT_STATUS.SCHEDULED,
    foreman_worker_id: p.foreman_worker_id || null,
    ...toSiteManagerColumns(getSiteManagerSlots(p)),
    customerId: p.customerId || null,
    is_prime_contractor: p.is_prime_contractor || false,
    startDate: p.startDate || null,
    endDate: p.endDate || null,
    bar_color: p.bar_color || null,
    // 契約金額（税抜）。null は未入力（0 円と区別する）
    contract_amount: p.contract_amount ?? null,
    show_on_home: p.show_on_home ?? true,
    ...projectEarlyFields(p),
});

// 1 現場ぶんの明細（工種・日報・協力業者・契約・出発時間）を画面用の形にする
const mapProjectDetails = ({ tasks, records, subcontractors, contracts, departures }) => ({
    masterData: tasks.map(t => ({
        id: t.id,
        task: t.name || '',
        target: t.target_hours || 0,
        estimatedAmount: t.estimated_amount || 0
    })),
    progressData: Object.fromEntries(tasks.map(t => [t.id, t.progress_percentage || 0])),
    records: records.map(r => ({
        id: r.id,
        date: r.date,
        taskId: r.project_task_id,
        worker: r.worker_name || '',
        hours: r.hours || 0,
        overtime_hours: r.overtime_hours || 0,
        early_overtime_hours: r.early_overtime_hours || 0,
        early_unapproved_hours: r.early_unapproved_hours || 0,
        note: r.note || ''
    })),
    subcontractors,
    subcontractContracts: contracts,
    departures,
    _isLoaded: true
});

// 作業員に資格を付ける。名前の無い行は除く
const withCertifications = (workers, certs) => (workers || [])
    .filter(w => w.name && w.name.trim() !== '')
    .map(w => ({ ...w, certifications: (certs || []).filter(c => Number(c.workerId) === Number(w.id)) }));

const fetchWorkersResult = () => supabase.from('Workers').select('*').order('display_order', { ascending: true, nullsFirst: false });
const fetchCertificationsResult = () => supabase.from('WorkerCertifications').select('*');

/** 指定した現場の明細をまとめて取る（互いに依存しないので並列）。出発時間だけは読めなくても続ける */
async function fetchDetailRows(projectIds, onDeparturesError) {
    const [tasks, records, subs, contracts, departures] = await Promise.all([
        // 工種・協力業者も、現場が増えると取得上限（1000件）を超えるため全件取得する
        fetchAllPages(() => supabase
            .from('ProjectTasks')
            .select('*')
            .in('projectId', projectIds)
            .order('order', { ascending: true })
            .order('id', { ascending: true })),
        // 日報は件数が増え続けるため、取得上限（1000件）で切れないようページを分けて全件取得する
        fetchAllPages(() => supabase
            .from('TaskRecords')
            .select('*')
            .in('project_id', projectIds)
            .order('date', { ascending: false })
            .order('id', { ascending: true })),
        fetchAllPages(() => supabase
            .from('SubcontractorRecords')
            .select('*')
            .in('project_id', projectIds)
            .order('id', { ascending: true })),
        // 協力業者の契約（常用・請負）。請負の契約金額は協力業者費に加わる
        fetchAllPages(() => supabase
            .from('SubcontractContracts')
            .select('*')
            .in('project_id', projectIds)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })),
        // 遠方の現場の出発時間（原価の「移動（早出）」）
        fetchDeparturesByProjects(projectIds).catch((e) => {
            onDeparturesError(e);
            return [];
        }),
    ]);
    for (const { error } of [tasks, records, subs]) if (error) throw error;
    if (contracts.error && !isMissingTable(contracts.error)) throw contracts.error;
    return {
        tasks: tasks.data || [],
        records: records.data || [],
        subcontractors: subs.data || [],
        contracts: contracts.data || [],
        departures: departures || [],
    };
}

/**
 * 明細を読まない現場（完了）の原価の集計。DB の get_project_cost_summaries が工種ごとの実績などを合計して返す。
 * 取れなくても一覧は出す（損益は「未集計」になる）。マイグレーション（20261225000000）の適用前もここに入る。
 */
async function fetchCostSummaries(projectIds) {
    if (projectIds.length === 0) return new Map();
    const { data, error } = await supabase.rpc('get_project_cost_summaries', { p_project_ids: projectIds });
    if (error) {
        console.error('原価集計の取得エラー:', error);
        return new Map();
    }
    return new Map((data || []).map(row => [Number(row.project_id), {
        items: row.items || [],
        subcontractorCost: Number(row.subcontractor_cost) || 0,
        travelHours: Number(row.travel_hours) || 0,
    }]));
}

export function useSupabaseData(showToast) {
    const [projects, setProjects] = useState([]);
    const [workers, setWorkers] = useState([]);
    const [customers, setCustomers] = useState([]);
    const [hourlyWage, setHourlyWage] = useState(DEFAULT_HOURLY_WAGE);
    // AIによるExcel項目名最適化機能は現在無効化中（コード・UIは utils/aiOptimizeUtils.js に温存）。
    // 再度有効化する場合はこの初期値を true に戻すだけでよい。
    const [isGeminiEnabled, setIsGeminiEnabled] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    const notifyDeparturesError = useCallback((e) => {
        console.error('出発時間の取得エラー:', e);
        if (showToast) showToast('会社出発時間を読み込めませんでした。損益の「移動（早出）」が含まれていません。', 'error');
    }, [showToast]);

    const fetchAllData = useCallback(async (forceActiveId = null, setActiveProjectId) => {
        if (!supabase) return;
        setIsLoading(true);
        try {
            // LocalStorage からのアクティブID復元や forceActiveId の確認
            const savedId = localStorage.getItem('cost-app-activeProjectId');
            const restoredId = savedId ? Number(JSON.parse(savedId)) : null;
            const targetActiveId = forceActiveId ? Number(forceActiveId) : restoredId;

            // マスタ・工事一覧・時給は互いに依存しないので並列に取る
            const [workersRes, certsRes, customersRes, projectsRes, wage] = await Promise.all([
                fetchWorkersResult(),
                fetchCertificationsResult(),
                supabase.from('Customers').select('*').order('name', { ascending: true }),
                supabase.from('Projects').select('*').order('order', { ascending: true }),
                // 人工単価（cost_settings）へのアクセスは useSystemSettings.js に集約している
                fetchHourlyWage().catch((e) => {
                    // 時給が取れなくても他のマスタ表示は続行する（既定値のまま）
                    console.error('人工単価の取得エラー:', e);
                    return null;
                }),
            ]);
            for (const { error } of [workersRes, certsRes, customersRes, projectsRes]) if (error) throw error;

            setWorkers(withCertifications(workersRes.data, certsRes.data));
            setCustomers(customersRes.data || []);
            if (wage != null) setHourlyWage(wage);

            // 明細を読む現場（完了以外 ＋ 現在表示予定のアクティブID）と、集計だけ取る現場に分ける
            const pData = projectsRes.data || [];
            const needsDetails = (p) => p.status !== PROJECT_STATUS.COMPLETED || p.id === targetActiveId;
            const detailIds = pData.filter(needsDetails).map(p => p.id);
            const summaryIds = pData.filter(p => !needsDetails(p)).map(p => p.id);

            const [rows, costSummaries] = await Promise.all([
                detailIds.length > 0 ? fetchDetailRows(detailIds, notifyDeparturesError) : null,
                fetchCostSummaries(summaryIds),
            ]);

            // ローカルステート用の構造にマッピング
            const loadedProjects = pData.map(p => {
                if (!needsDetails(p)) {
                    return {
                        ...mapProjectRow(p),
                        masterData: [],
                        departures: [],
                        records: [],
                        progressData: {},
                        subcontractors: [],
                        subcontractContracts: [],
                        costSummary: costSummaries.get(p.id) || null,
                        _isLoaded: false
                    };
                }
                return {
                    ...mapProjectRow(p),
                    ...mapProjectDetails({
                        tasks: rows.tasks.filter(t => t.projectId === p.id),
                        records: rows.records.filter(r => r.project_id === p.id),
                        subcontractors: rows.subcontractors.filter(s => s.project_id === p.id),
                        contracts: rows.contracts.filter(c => c.project_id === p.id),
                        departures: rows.departures.filter(d => d.project_id === p.id),
                    }),
                };
            });

            setProjects(loadedProjects);

            // ActiveProjectの復元
            if (loadedProjects.length > 0 && setActiveProjectId) {
                if (forceActiveId && loadedProjects.some(lp => lp.id === Number(forceActiveId))) {
                    setActiveProjectId(Number(forceActiveId));
                } else {
                    if (restoredId && loadedProjects.some(lp => lp.id === restoredId)) {
                        setActiveProjectId(restoredId);
                    } else {
                        setActiveProjectId(loadedProjects[0].id);
                    }
                }
            } else if (setActiveProjectId) {
                setActiveProjectId(null);
            }
        } catch (error) {
            console.error('データ取得エラー:', error);
            if (showToast) showToast('データ取得エラー: ' + errorReason(error), 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast, notifyDeparturesError]);

    // 作業員（資格つき）だけ取り直す。資格の登録・削除のほか、下請け会社マスタを変えたとき
    // （同期トリガーが Workers の配置行も変えるため）に使う
    const refreshWorkers = useCallback(async () => {
        if (!supabase) return;
        try {
            const [workersRes, certsRes] = await Promise.all([fetchWorkersResult(), fetchCertificationsResult()]);
            if (workersRes.error) throw workersRes.error;
            if (certsRes.error) throw certsRes.error;
            setWorkers(withCertifications(workersRes.data, certsRes.data));
        } catch (e) {
            console.error('作業員の再取得エラー:', e);
            if (showToast) showToast('作業員の再取得に失敗しました', 'error');
        }
    }, [showToast]);

    // 特定プロジェクトの詳細データを非同期で遅延取得する関数
    const fetchProjectDetails = useCallback(async (projectId) => {
        if (!supabase || !projectId) return;

        setIsLoading(true);
        try {
            const details = mapProjectDetails(await fetchDetailRows([projectId], notifyDeparturesError));
            setProjects(prev => prev.map(p => (p.id === projectId ? { ...p, ...details } : p)));
        } catch (e) {
            console.error('工事詳細の遅延取得エラー:', e);
            if (showToast) showToast('工事詳細のロードに失敗しました', 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast, notifyDeparturesError]);

    return {
        projects,
        setProjects,
        workers,
        setWorkers,
        refreshWorkers,
        customers,
        setCustomers,
        hourlyWage,
        setHourlyWage,
        isGeminiEnabled,
        setIsGeminiEnabled,
        isLoading,
        setIsLoading,
        fetchAllData,
        fetchProjectDetails
    };
}
