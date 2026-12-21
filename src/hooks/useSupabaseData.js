import { useState, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { PROJECT_STATUS } from '../utils/constants';
import { getSiteManagerSlots, toSiteManagerColumns } from '../utils/siteManagers';
import { fetchSystemSettings, DEFAULT_HOURLY_WAGE } from './useSystemSettings';
import { fetchDeparturesByProjects } from './useWorkerDepartures';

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

export function useSupabaseData(showToast) {
    const [projects, setProjects] = useState([]);
    const [workers, setWorkers] = useState([]);
    const [customers, setCustomers] = useState([]);
    const [hourlyWage, setHourlyWage] = useState(DEFAULT_HOURLY_WAGE);
    // AIによるExcel項目名最適化機能は現在無効化中（コード・UIは utils/aiOptimizeUtils.js に温存）。
    // 再度有効化する場合はこの初期値を true に戻すだけでよい。
    const [isGeminiEnabled, setIsGeminiEnabled] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    const fetchAllData = useCallback(async (forceActiveId = null, setActiveProjectId) => {
        if (!supabase) return;
        setIsLoading(true);
        try {
            // LocalStorage からのアクティブID復元や forceActiveId の確認
            const savedId = localStorage.getItem('cost-app-activeProjectId');
            const restoredId = savedId ? Number(JSON.parse(savedId)) : null;
            const targetActiveId = forceActiveId ? Number(forceActiveId) : restoredId;

            // Workers取得
            const { data: wData, error: wError } = await supabase.from('Workers').select('*').order('display_order', { ascending: true, nullsFirst: false });
            if (wError) throw wError;

            // WorkerCertifications取得
            const { data: cData, error: cError } = await supabase.from('WorkerCertifications').select('*');
            if (cError) throw cError;

            if (wData) {
                const validWorkers = wData.filter(w => w.name && w.name.trim() !== '');
                const workersWithCerts = validWorkers.map(w => ({
                    ...w,
                    certifications: cData ? cData.filter(c => Number(c.workerId) === Number(w.id)) : []
                }));
                setWorkers(workersWithCerts);
            }

            // Customers取得
            const { data: custData, error: custError } = await supabase.from('Customers').select('*').order('name', { ascending: true });
            if (custError) throw custError;
            if (custData) setCustomers(custData);

            // Projects取得 (一覧用のため全件取得)
            const { data: pData, error: pError } = await supabase.from('Projects').select('*').order('order', { ascending: true });
            if (pError) throw pError;

            // アクティブなプロジェクトIDリスト（完了以外 ＋ 現在表示予定のアクティブID）
            const activeProjectIds = pData ? pData.filter(p => p.status !== PROJECT_STATUS.COMPLETED).map(p => p.id) : [];
            if (targetActiveId && !activeProjectIds.includes(targetActiveId)) {
                activeProjectIds.push(targetActiveId);
            }

            // 詳細データを activeProjectIds に絞って取得
            let tData = [];
            let rData = [];
            let sData = [];
            let ctData = [];
            let dData = [];

            if (activeProjectIds.length > 0) {
                // 工種・協力業者も、現場が増えると取得上限（1000件）を超えるため全件取得する
                const { data: tasks, error: tError } = await fetchAllPages(() => supabase
                    .from('ProjectTasks')
                    .select('*')
                    .in('projectId', activeProjectIds)
                    .order('order', { ascending: true })
                    .order('id', { ascending: true }));
                if (tError) throw tError;
                tData = tasks || [];

                // 日報は件数が増え続けるため、取得上限（1000件）で切れないようページを分けて全件取得する
                const { data: records, error: rError } = await fetchAllPages(() => supabase
                    .from('TaskRecords')
                    .select('*')
                    .in('project_id', activeProjectIds)
                    .order('date', { ascending: false })
                    .order('id', { ascending: true }));
                if (rError) throw rError;
                rData = records || [];

                const { data: subs, error: sError } = await fetchAllPages(() => supabase
                    .from('SubcontractorRecords')
                    .select('*')
                    .in('project_id', activeProjectIds)
                    .order('id', { ascending: true }));
                if (sError) throw sError;
                sData = subs || [];

                // 協力業者の契約（常用・請負）。請負の契約金額は協力業者費に加わる
                const { data: contracts, error: ctError } = await fetchAllPages(() => supabase
                    .from('SubcontractContracts')
                    .select('*')
                    .in('project_id', activeProjectIds)
                    .order('created_at', { ascending: true }));
                if (ctError && !isMissingTable(ctError)) throw ctError;
                ctData = contracts || [];

                // 遠方の現場の出発時間（原価の「移動（早出）」）。読めなくても一覧は出す
                try {
                    dData = await fetchDeparturesByProjects(activeProjectIds);
                } catch (e) {
                    console.error('出発時間の取得エラー:', e);
                    if (showToast) showToast('会社出発時間を読み込めませんでした。損益の「移動（早出）」が含まれていません。', 'error');
                }
            }

            // system_settings へのアクセスは useSystemSettings.js に集約している
            try {
                const settingsData = await fetchSystemSettings('hourly_wage');
                if (settingsData) setHourlyWage(settingsData.hourly_wage);
            } catch (e) {
                // 時給が取れなくても他のマスタ表示は続行する（既定値のまま）
                console.error('システム設定取得エラー:', e);
            }

            // ローカルステート用の構造にマッピング
            const loadedProjects = pData.map(p => {
                const isLoaded = activeProjectIds.includes(p.id);

                if (!isLoaded) {
                    return {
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
                        show_on_home: p.show_on_home ?? true,
                        ...projectEarlyFields(p),
                        masterData: [],
                        departures: [],
                        records: [],
                        progressData: {},
                        subcontractors: [],
                        subcontractContracts: [],
                        _isLoaded: false
                    };
                }

                const myTasks = tData.filter(t => t.projectId === p.id);
                const myRecords = rData.filter(r => r.project_id === p.id);

                const masterData = myTasks.map(t => ({
                    id: t.id,
                    task: t.name || '',
                    target: t.target_hours || 0,
                    estimatedAmount: t.estimated_amount || 0
                }));

                const progressData = {};
                myTasks.forEach(t => {
                    progressData[t.id] = t.progress_percentage || 0;
                });

                const records = myRecords.map(r => ({
                    id: r.id,
                    date: r.date,
                    taskId: r.project_task_id,
                    worker: r.worker_name || '',
                    hours: r.hours || 0,
                    overtime_hours: r.overtime_hours || 0,
                    early_overtime_hours: r.early_overtime_hours || 0,
                    early_unapproved_hours: r.early_unapproved_hours || 0,
                    note: r.note || ''
                }));

                const mySubcontractors = (sData || []).filter(s => s.project_id === p.id);
                const myContracts = (ctData || []).filter(c => c.project_id === p.id);

                return {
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
                    show_on_home: p.show_on_home ?? true,
                    ...projectEarlyFields(p),
                    masterData,
                    departures: (dData || []).filter(d => d.project_id === p.id),
                    records,
                    progressData,
                    subcontractors: mySubcontractors,
                    subcontractContracts: myContracts,
                    _isLoaded: true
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
            if (showToast) showToast('データ取得エラー: ' + error.message, 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast]);

    // 作業員（資格つき）だけ取り直す。下請け会社マスタを変えると、同期トリガーが Workers の配置行も変えるため
    const refreshWorkers = useCallback(async () => {
        if (!supabase) return;
        try {
            const { data: wData, error: wError } = await supabase.from('Workers').select('*').order('display_order', { ascending: true, nullsFirst: false });
            if (wError) throw wError;
            const { data: cData, error: cError } = await supabase.from('WorkerCertifications').select('*');
            if (cError) throw cError;
            const validWorkers = (wData || []).filter(w => w.name && w.name.trim() !== '');
            setWorkers(validWorkers.map(w => ({
                ...w,
                certifications: cData ? cData.filter(c => Number(c.workerId) === Number(w.id)) : []
            })));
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
            // 対象プロジェクトの ProjectTasks
            const { data: tData, error: tError } = await supabase
                .from('ProjectTasks')
                .select('*')
                .eq('projectId', projectId)
                .order('order', { ascending: true });
            if (tError) throw tError;

            // 対象プロジェクトの TaskRecords
            const { data: rData, error: rError } = await fetchAllPages(() => supabase
                .from('TaskRecords')
                .select('*')
                .eq('project_id', projectId)
                .order('date', { ascending: false })
                .order('id', { ascending: true }));
            if (rError) throw rError;

            // 対象プロジェクトの SubcontractorRecords
            const { data: sData, error: sError } = await supabase
                .from('SubcontractorRecords')
                .select('*')
                .eq('project_id', projectId);
            if (sError) throw sError;

            // 対象プロジェクトの協力業者契約
            const { data: ctData, error: ctError } = await supabase
                .from('SubcontractContracts')
                .select('*')
                .eq('project_id', projectId);
            if (ctError && !isMissingTable(ctError)) throw ctError;

            // データのマッピング
            const masterData = (tData || []).map(t => ({
                id: t.id,
                task: t.name || '',
                target: t.target_hours || 0,
                estimatedAmount: t.estimated_amount || 0
            }));

            const progressData = {};
            (tData || []).forEach(t => {
                progressData[t.id] = t.progress_percentage || 0;
            });

            const records = (rData || []).map(r => ({
                id: r.id,
                date: r.date,
                taskId: r.project_task_id,
                worker: r.worker_name || '',
                hours: r.hours || 0,
                overtime_hours: r.overtime_hours || 0,
                early_overtime_hours: r.early_overtime_hours || 0,
                    early_unapproved_hours: r.early_unapproved_hours || 0,
                note: r.note || ''
            }));

            const subcontractors = sData || [];
            const subcontractContracts = ctData || [];
            let departures = [];
            try {
                departures = await fetchDeparturesByProjects([projectId]);
            } catch (e) {
                console.error('出発時間の取得エラー:', e);
                if (showToast) showToast('会社出発時間を読み込めませんでした。損益の「移動（早出）」が含まれていません。', 'error');
            }

            // projects ステートの更新
            setProjects(prev => prev.map(p => {
                if (p.id === projectId) {
                    return {
                        ...p,
                        masterData,
                        records,
                        progressData,
                        subcontractors,
                        subcontractContracts,
                        departures,
                        _isLoaded: true
                    };
                }
                return p;
            }));

        } catch (e) {
            console.error('工事詳細の遅延取得エラー:', e);
            if (showToast) showToast('工事詳細のロードに失敗しました', 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast]);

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
