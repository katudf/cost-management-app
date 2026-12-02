import { describe, it, expect } from 'vitest';
import {
    getSiteManagerIds, packSiteManagerIds, toSiteManagerColumns, isSiteManagerApprover,
    isSiteManagerMember, resolveOvertimeApprover, splitApprovalsBySiteManager,
} from './siteManagers';

const workers = [
    { id: 1, name: '職長 太郎' },
    { id: 2, name: '管理 一郎' },
    { id: 3, name: '管理 二郎' },
    { id: 4, name: '作業 三郎' },
    { id: 5, name: '管理 五郎 ' },
];

const project = {
    id: 10,
    foreman_worker_id: 1,
    site_manager_1_worker_id: 2,
    site_manager_2_worker_id: 3,
    site_manager_3_worker_id: 5,
    site_manager_4_worker_id: null,
};
const noManagerProject = { id: 20, foreman_worker_id: 1 };

describe('packSiteManagerIds', () => {
    it('空き枠と重複を除いて上に詰め、長さ 4 にする', () => {
        expect(packSiteManagerIds([null, '3', 3, 7])).toEqual([3, 7, null, null]);
        expect(packSiteManagerIds([])).toEqual([null, null, null, null]);
        expect(packSiteManagerIds(['', undefined, 2, null])).toEqual([2, null, null, null]);
    });

    it('列の形にする', () => {
        expect(toSiteManagerColumns([2, 3, null, null])).toEqual({
            site_manager_1_worker_id: 2,
            site_manager_2_worker_id: 3,
            site_manager_3_worker_id: null,
            site_manager_4_worker_id: null,
        });
    });
});

describe('判定', () => {
    it('管理者の ID を枠の順に返す', () => {
        expect(getSiteManagerIds(project)).toEqual([2, 3, 5]);
        expect(getSiteManagerIds(noManagerProject)).toEqual([]);
        expect(getSiteManagerIds(undefined)).toEqual([]);
    });

    it('承認者は管理者 1 番目だけ', () => {
        expect(isSiteManagerApprover(project, 2)).toBe(true);
        expect(isSiteManagerApprover(project, '2')).toBe(true);
        expect(isSiteManagerApprover(project, 3)).toBe(false);
        expect(isSiteManagerApprover(noManagerProject, 1)).toBe(false);
    });

    it('申請者が管理者かを名前（前後の空白を除く）で判定する', () => {
        expect(isSiteManagerMember(project, workers, '管理 一郎')).toBe(true);
        expect(isSiteManagerMember(project, workers, ' 管理 二郎')).toBe(true);
        expect(isSiteManagerMember(project, workers, '管理 五郎')).toBe(true);
        expect(isSiteManagerMember(project, workers, '作業 三郎')).toBe(false);
        expect(isSiteManagerMember(project, workers, '職長 太郎')).toBe(false);
        expect(isSiteManagerMember(project, workers, '')).toBe(false);
        expect(isSiteManagerMember(noManagerProject, workers, '管理 一郎')).toBe(false);
    });
});

describe('resolveOvertimeApprover', () => {
    it('管理者 1 番目の本人は自己承認', () => {
        expect(resolveOvertimeApprover(project, workers, '管理 一郎')).toEqual({ kind: 'self', name: '管理 一郎' });
    });

    it('管理者 2〜4 番目は管理者 1 番目が承認する', () => {
        expect(resolveOvertimeApprover(project, workers, '管理 二郎')).toEqual({ kind: 'site_manager', name: '管理 一郎' });
    });

    it('それ以外は職長が承認する（職長本人も含む）', () => {
        expect(resolveOvertimeApprover(project, workers, '作業 三郎')).toEqual({ kind: 'foreman', name: '職長 太郎' });
        expect(resolveOvertimeApprover(project, workers, '職長 太郎')).toEqual({ kind: 'foreman', name: '職長 太郎' });
    });

    it('管理者 0 人の現場は全員を職長が承認する', () => {
        expect(resolveOvertimeApprover(noManagerProject, workers, '管理 一郎')).toEqual({ kind: 'foreman', name: '職長 太郎' });
    });

    it('職長も管理者もいなければ none', () => {
        expect(resolveOvertimeApprover({ id: 30 }, workers, '作業 三郎')).toEqual({ kind: 'none', name: '' });
    });
});

describe('splitApprovalsBySiteManager', () => {
    it('管理者の申請とそれ以外に分ける', () => {
        const approvals = [
            { id: 1, project_id: 10, worker_name: '管理 二郎' },
            { id: 2, project_id: 10, worker_name: '作業 三郎' },
            { id: 3, project_id: 20, worker_name: '管理 二郎' },
            { id: 4, project_id: 10, worker_name: '管理 一郎' },
        ];
        const { managerApps, otherApps } = splitApprovalsBySiteManager(approvals, [project, noManagerProject], workers);
        expect(managerApps.map(a => a.id)).toEqual([1, 4]);
        expect(otherApps.map(a => a.id)).toEqual([2, 3]);
    });
});
