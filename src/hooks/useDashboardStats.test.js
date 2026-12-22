import { describe, it, expect, vi } from 'vitest';

// DOM を使わずにフックの計算だけを動かす
vi.mock('react', () => ({ useState: (v) => [v, () => {}], useMemo: (fn) => fn() }));

import { useDashboardStats } from './useDashboardStats';
import { PROJECT_STATUS } from '../utils/constants';

const project = (over = {}) => ({
    id: 1, siteName: '現場A', status: PROJECT_STATUS.COMPLETED, _isLoaded: true,
    masterData: [{ id: 10, task: '下地処理', target: 100 }, { id: 11, task: '上塗り', target: 200 }],
    records: [{ taskId: 10, hours: 90, date: '2026-12-01', worker: '田中' }],
    progressData: {}, departures: [], subcontractors: [], subcontractContracts: [],
    ...over,
});
const run = (p) => {
    const stats = useDashboardStats({ projects: [p], activeProject: p, hourlyWage: 1000 });
    return { sheet: stats.summaryData, list: stats.allProjectsSummary[0] };
};

describe('useDashboardStats（管理シート）', () => {
    it.each([
        ['一部の工種だけ日報がある完了現場', {}, 10000],
        ['日報も費用も無い完了現場', { records: [] }, null],
        ['移動だけがある完了現場', { records: [], departures: [{ travel_hours: 1.5, date: '2026-12-01' }] }, -1500],
        ['協力業者費だけがある完了現場', { records: [], subcontractors: [{ worker_count: 2, unit_price: 20000 }] }, -40000],
        ['施工中の現場', { status: PROJECT_STATUS.IN_PROGRESS, progressData: { 10: 50, 11: 0 } }, -80000],
    ])('%s: 一覧と同じ損益になる', (_, over, expected) => {
        const { sheet, list } = run(project(over));
        expect(sheet.totalPredictedProfitLoss).toBe(expected);
        expect(list.predictedProfitLoss).toBe(expected);
    });

    it('完了現場の日報の無い工種は、工数差異と損益を出さない', () => {
        const [a, b] = run(project()).sheet.items;
        expect(a).toMatchObject({ progress: 100, variance: 10, predictedProfitLoss: 10000, status: 'ok' });
        expect(b).toMatchObject({ progress: 100, variance: null, predictedProfitLoss: null, status: 'unreported' });
    });

    it('明細を読み込めていない現場は、記録が無い現場と区別する', () => {
        const { sheet } = run(project({ _isLoaded: false, masterData: [], records: [] }));
        expect(sheet).toMatchObject({ isDetailMissing: true, totalPredictedProfitLoss: null });
        expect(run(project({ records: [] })).sheet.isDetailMissing).toBe(false);
    });
});
