import { describe, it, expect } from 'vitest';
import {
    selectableWorkersOf,
    assignmentWorkersOf,
    chooseStaffWorker,
    freshWorker,
    taskRecordsCacheKey,
    workerDailyRecordsCacheKey,
    allTaskRecordsCacheKey,
    planDailyRecordCacheRefresh,
    type DirectoryWorker,
} from './workerAppSelectors';
import { workerStorageKey, projectStorageKey } from './safeStorage';

const TODAY = new Date('2026-12-10T03:00:00Z');

const directory: DirectoryWorker[] = [
    { id: 1, name: '田中', worker_type: '作業員' },
    { id: 2, name: '事務 花子', worker_type: '事務' },
    { id: 3, name: '退職 太郎', worker_type: '作業員', resignation_date: '2026-12-10' },
    { id: 4, name: '予定 次郎', worker_type: '作業員', resignation_date: '2026-12-11' },
    { id: 5, name: '下請A', worker_type: '作業員', subcontractor_id: 9 },
    { id: 6, name: '  ', worker_type: '作業員' },
    { id: 7, name: '非表示', worker_type: '管理', show_in_assignment: false },
];

describe('selectableWorkersOf / assignmentWorkersOf', () => {
    it('日報を入力できるのは、名前があり、退職しておらず（退職日の前日まで在籍）、事務でも下請けの行でもない人', () => {
        expect(selectableWorkersOf(directory, TODAY).map(w => w.id)).toEqual([1, 4, 7]);
    });

    it('配置表は「配置表に表示」で判定し、事務・下請けの行も出す', () => {
        expect(assignmentWorkersOf(directory, TODAY).map(w => w.id)).toEqual([1, 2, 4, 5]);
    });
});

describe('chooseStaffWorker', () => {
    const selectable = selectableWorkersOf(directory, TODAY);
    const base = { workerIdParam: null, directory, selectableWorkers: selectable, savedWorker: null, currentWorker: null };

    it('?workerId= が最優先（名簿にいれば退職者でも選ぶ）', () => {
        expect(chooseStaffWorker({ ...base, workerIdParam: '3', savedWorker: { id: 1 } })?.id).toBe(3);
    });

    it('次に端末に保存した作業員。退職・削除されていたら使わない', () => {
        expect(chooseStaffWorker({ ...base, savedWorker: { id: '4' } })?.id).toBe(4);
        expect(chooseStaffWorker({ ...base, savedWorker: { id: 3 }, currentWorker: { id: 7, name: '旧名' } })?.id).toBe(7);
    });

    it('次に本人（名簿の最新の名前に差し替える）', () => {
        expect(chooseStaffWorker({ ...base, currentWorker: { id: 7, name: '旧名' } })?.name).toBe('非表示');
    });

    it('最後に名簿の先頭。誰もいなければ null', () => {
        expect(chooseStaffWorker(base)?.id).toBe(1);
        expect(chooseStaffWorker({ ...base, selectableWorkers: [] })).toBeNull();
        expect(chooseStaffWorker({ ...base, directory: null, selectableWorkers: null, workerIdParam: '1' })).toBeNull();
    });
});

describe('freshWorker', () => {
    it('名簿にいれば名簿の内容、いなければそのまま', () => {
        expect(freshWorker(directory, { id: '1', name: '旧' }).name).toBe('田中');
        expect(freshWorker(directory, { id: 99, name: 'そのまま' }).name).toBe('そのまま');
        expect(freshWorker(null, { id: 1, name: 'そのまま' }).name).toBe('そのまま');
    });
});

describe('端末保存のキー（形を変えると端末のキャッシュ・選択が読めなくなる）', () => {
    it('日報のキャッシュのキー', () => {
        expect(taskRecordsCacheKey(12, 7, '2026-12-01')).toBe('task-records-12-7-2026-12-01');
        expect(workerDailyRecordsCacheKey(7, '2026-12-01')).toBe('worker-daily-records-7-2026-12-01');
        expect(allTaskRecordsCacheKey('12')).toBe('all-task-records-12');
    });

    it('選んだ作業員・現場のキー（safeStorage）', () => {
        expect(workerStorageKey('uid-1')).toBe('cost-app-worker:uid-1');
        expect(projectStorageKey('uid-1')).toBe('cost-app-worker-project:uid-1');
        expect(workerStorageKey(null)).toBe('cost-app-worker:');
    });
});

describe('planDailyRecordCacheRefresh', () => {
    const records = [{ id: 1, project_id: 12 }, { id: 2, project_id: '13' }];

    it('取り直せたら現場ごとの記録（空も含む）とその日の全体を書き、職長用の全体キャッシュは消す', () => {
        expect(planDailyRecordCacheRefresh(7, '2026-12-01', ['12', '14'], records)).toEqual({
            writes: [
                { key: 'task-records-12-7-2026-12-01', data: [records[0]] },
                { key: 'task-records-14-7-2026-12-01', data: [] },
                { key: 'worker-daily-records-7-2026-12-01', data: records },
            ],
            removes: ['all-task-records-12', 'all-task-records-14'],
        });
    });

    it('取り直せなかったら（null）古い内容を残さないよう消す', () => {
        expect(planDailyRecordCacheRefresh(7, '2026-12-01', new Set(['12']), null)).toEqual({
            writes: [],
            removes: ['task-records-12-7-2026-12-01', 'all-task-records-12', 'worker-daily-records-7-2026-12-01'],
        });
    });
});
