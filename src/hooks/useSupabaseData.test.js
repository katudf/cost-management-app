import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ tables: {}, rpc: null, calls: [], states: [], index: 0 }));

// DOM を使わずにフックを動かすための最小の react（状態は h.states に置き、render() のたびに読み直す）
vi.mock('react', () => ({
    useState: (initial) => {
        const i = h.index++;
        if (h.states.length <= i) h.states.push(initial);
        return [h.states[i], (v) => { h.states[i] = typeof v === 'function' ? v(h.states[i]) : v; }];
    },
    useCallback: (fn) => fn,
}));

vi.mock('../lib/supabase', () => {
    const query = (table) => {
        const filters = [];
        const q = {
            select: () => q, order: () => q, range: () => q,
            in: (col, ids) => { filters.push(r => ids.includes(r[col])); h.calls.push({ table, col, ids }); return q; },
            then: (ok, ng) => Promise.resolve(h.tables[table] instanceof Error
                ? { data: null, error: h.tables[table] }
                : { data: (h.tables[table] || []).filter(r => filters.every(f => f(r))), error: null }).then(ok, ng),
        };
        return q;
    };
    return { supabase: { from: query, rpc: (name, args) => { h.calls.push({ rpc: name, args }); return Promise.resolve(h.rpc); } } };
});
vi.mock('./useSystemSettings', () => ({ DEFAULT_HOURLY_WAGE: 3500, fetchSystemSettings: vi.fn(async () => ({ hourly_wage: 4000 })) }));
vi.mock('./useWorkerDepartures', () => ({ fetchDeparturesByProjects: vi.fn(async () => []) }));

import { useSupabaseData } from './useSupabaseData';
import { fetchDeparturesByProjects } from './useWorkerDepartures';

const setup = async () => {
    const showToast = vi.fn();
    const setActive = vi.fn();
    h.states = [];
    const result = { get current() { h.index = 0; return useSupabaseData(showToast); } };
    await result.current.fetchAllData(null, setActive);
    return { result, showToast, setActive };
};

describe('useSupabaseData', () => {
    beforeEach(() => {
        vi.stubGlobal('localStorage', { getItem: () => null });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        h.calls = [];
        h.rpc = { data: [{ project_id: 2, items: [{ target: 10, actual: 5, progress: 100 }], subcontractor_cost: '1200', travel_hours: '0.5' }], error: null };
        h.tables = {
            Workers: [{ id: 1, name: '田中' }, { id: 2, name: ' ' }],
            WorkerCertifications: [{ id: 5, workerId: 1, name: '一級塗装' }],
            Customers: [{ id: 1, name: 'A社' }],
            Projects: [{ id: 1, name: '現場A', status: '施工中' }, { id: 2, name: '現場B', status: '完了' }],
            ProjectTasks: [{ id: 10, projectId: 1, name: '下塗', target_hours: 8, progress_percentage: 50 }, { id: 20, projectId: 2, name: '上塗' }],
            TaskRecords: [{ id: 100, project_id: 1, project_task_id: 10, hours: 4, worker_name: '田中' }],
        };
    });

    it('完了以外は明細を、完了した現場は集計だけを読む', async () => {
        const { result, setActive } = await setup();
        const [a, b] = result.current.projects;
        expect(a).toMatchObject({ _isLoaded: true, progressData: { 10: 50 } });
        expect(a.records).toEqual([expect.objectContaining({ taskId: 10, worker: '田中', hours: 4 })]);
        expect(b).toMatchObject({ _isLoaded: false, masterData: [], costSummary: { subcontractorCost: 1200, travelHours: 0.5 } });
        expect(h.calls.find(c => c.rpc).args).toEqual({ p_project_ids: [2] });
        expect(h.calls.filter(c => c.table).every(c => !c.ids.includes(2))).toBe(true);
        expect(result.current.workers).toEqual([{ id: 1, name: '田中', certifications: [h.tables.WorkerCertifications[0]] }]);
        expect(result.current.hourlyWage).toBe(4000);
        expect(setActive).toHaveBeenCalledWith(1);
        expect(result.current.isLoading).toBe(false);
    });

    it('集計を取れなくても一覧は出す（損益は未集計のまま）', async () => {
        h.rpc = { data: null, error: { code: 'PGRST202', message: 'not found' } };
        const { result, showToast } = await setup();
        expect(result.current.projects[1].costSummary).toBeNull();
        expect(result.current.projects).toHaveLength(2);
        expect(showToast).not.toHaveBeenCalled();
    });

    it('契約テーブルが無い（適用前）ときは続け、日報が読めないときはエラーにする', async () => {
        h.tables.SubcontractContracts = Object.assign(new Error('none'), { code: '42P01' });
        const ok = await setup();
        expect(ok.result.current.projects).toHaveLength(2);
        h.tables.TaskRecords = new Error('boom');
        const ng = await setup();
        expect(ng.result.current.projects).toEqual([]);
        expect(ng.showToast).toHaveBeenCalledWith(expect.stringContaining('boom'), 'error');
        expect(ng.result.current.isLoading).toBe(false);
    });

    it('出発時間だけ読めないときは、知らせて続ける', async () => {
        fetchDeparturesByProjects.mockRejectedValueOnce(new Error('x'));
        const { result, showToast } = await setup();
        expect(result.current.projects[0]._isLoaded).toBe(true);
        expect(showToast).toHaveBeenCalledTimes(1);
    });

    it('完了した現場を開くと、その現場だけ明細を読む', async () => {
        const { result } = await setup();
        await result.current.fetchProjectDetails(2);
        expect(result.current.projects[1]).toMatchObject({ _isLoaded: true, siteName: '現場B', masterData: [expect.objectContaining({ id: 20 })] });
        expect(result.current.projects[0].masterData).toHaveLength(1);
    });

    it('refreshWorkers は作業員と資格だけを読み直す', async () => {
        const { result } = await setup();
        const before = result.current.projects;
        h.tables.WorkerCertifications = [];
        await result.current.refreshWorkers();
        expect(result.current.workers[0].certifications).toEqual([]);
        expect(result.current.projects).toBe(before);
    });
});
