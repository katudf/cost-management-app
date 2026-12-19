import { describe, it, expect } from 'vitest';
import {
    buildUnsubmittedList,
    isFullDayOffTitle,
    listDates,
    normalizeRange,
    shiftDateStr,
    UNSUBMITTED_MAX_RANGE_DAYS,
} from './unsubmittedReports';
import { WORKER_TYPE } from './constants';

const now = new Date('2026-12-10T03:00:00Z'); // 日本時間 2026-12-10 12:00
const today = '2026-12-10';

const workers = [
    { id: 1, name: '山田', resignation_date: null },
    { id: 2, name: '佐藤', resignation_date: null },
    { id: 3, name: '鈴木', resignation_date: '2026-12-01' }, // 退職済み
    { id: 4, name: '田中', resignation_date: '2026-12-31' }, // 退職予定（まだ在籍）
];

const base = (overrides = {}) => ({
    dates: ['2026-12-09', '2026-12-10'],
    workers,
    assignments: [],
    taskRecords: [],
    companyHolidays: [],
    projectNames: { 10: 'A現場', 20: 'B現場' },
    today,
    now,
    ...overrides,
});

describe('shiftDateStr / listDates', () => {
    it('月・年をまたいで日付をずらす', () => {
        expect(shiftDateStr('2026-12-31', 1)).toBe('2027-01-01');
        expect(shiftDateStr('2026-03-01', -1)).toBe('2026-02-28');
    });

    it('両端を含む日付の配列を作り、逆順なら空', () => {
        expect(listDates('2026-12-09', '2026-12-11')).toEqual(['2026-12-09', '2026-12-10', '2026-12-11']);
        expect(listDates('2026-12-11', '2026-12-09')).toEqual([]);
    });
});

describe('normalizeRange', () => {
    it('逆順なら入れ替える', () => {
        expect(normalizeRange('2026-12-10', '2026-12-01')).toEqual({ from: '2026-12-01', to: '2026-12-10' });
    });

    it('上限日数を超えたら開始日を詰める', () => {
        const r = normalizeRange('2026-01-01', '2026-12-10');
        expect(listDates(r.from, r.to)).toHaveLength(UNSUBMITTED_MAX_RANGE_DAYS);
        expect(r.to).toBe('2026-12-10');
    });

    it('maxDate より後の日付は maxDate に詰める', () => {
        expect(normalizeRange('2026-12-08', '2026-12-10', '2026-12-09')).toEqual({ from: '2026-12-08', to: '2026-12-09' });
        expect(normalizeRange('2026-12-10', '2026-12-11', '2026-12-09')).toEqual({ from: '2026-12-09', to: '2026-12-09' });
        expect(normalizeRange('2026-12-01', '2026-12-05', '2026-12-09')).toEqual({ from: '2026-12-01', to: '2026-12-05' });
    });
});

describe('isFullDayOffTitle', () => {
    it('終日の有給・振休と「休み」は終日の休み', () => {
        expect(isFullDayOffTitle('有給')).toBe(true);
        expect(isFullDayOffTitle('振休')).toBe(true);
        expect(isFullDayOffTitle('休み')).toBe(true);
    });

    it('半日休やその他の種別は終日の休みではない', () => {
        expect(isFullDayOffTitle('有給(午前)')).toBe(false);
        expect(isFullDayOffTitle('健診')).toBe(false);
        expect(isFullDayOffTitle(null)).toBe(false);
    });
});

describe('buildUnsubmittedList', () => {
    it('事務と下請け会社の配置行は対象外（作業員画面で日報を入力できない）', () => {
        const list = buildUnsubmittedList(base({
            workers: [
                ...workers,
                { id: 5, name: '事務の人', worker_type: WORKER_TYPE.OFFICE, resignation_date: null },
                { id: 6, name: '下請けA', subcontractor_id: 3, resignation_date: null },
            ],
            assignments: [
                { workerId: 5, projectId: 10, date: '2026-12-09' },
                { workerId: 6, projectId: 10, date: '2026-12-09' },
            ],
        }));
        expect(list).toEqual([]);
    });

    it('「日報を出さない」印の人は配置されていても対象外', () => {
        const list = buildUnsubmittedList(base({
            workers: [{ id: 7, name: '役員', worker_type: WORKER_TYPE.MANAGER, exclude_from_daily_report: true, resignation_date: null }],
            assignments: [{ workerId: 7, projectId: 10, date: '2026-12-09' }],
        }));
        expect(list).toEqual([]);
    });

    it('現場に配置されて日報が無い作業員を未提出にする', () => {
        const list = buildUnsubmittedList(base({
            assignments: [
                { workerId: 1, projectId: 10, date: '2026-12-09' },
                { workerId: 2, projectId: 20, date: '2026-12-09' },
            ],
            taskRecords: [{ worker_name: '佐藤', date: '2026-12-09' }],
        }));
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ date: '2026-12-09', workerId: 1, workerName: '山田', projectNames: ['A現場'], resigned: false });
    });

    it('別の現場の日報でも、その日に1件あれば提出済み', () => {
        const list = buildUnsubmittedList(base({
            assignments: [{ workerId: 1, projectId: 10, date: '2026-12-09' }],
            taskRecords: [{ worker_name: '山田', date: '2026-12-09' }],
        }));
        expect(list).toEqual([]);
    });

    it('配置が無い日・現場なしの行だけの日は対象外', () => {
        const list = buildUnsubmittedList(base({
            assignments: [{ workerId: 1, projectId: null, title: '健診', date: '2026-12-09' }],
        }));
        expect(list).toEqual([]);
    });

    it('終日の休みが同じ日にあれば対象外、半日休なら未提出として休みを添える', () => {
        const list = buildUnsubmittedList(base({
            assignments: [
                { workerId: 1, projectId: 10, date: '2026-12-09' },
                { workerId: 1, projectId: null, title: '有給', date: '2026-12-09' },
                { workerId: 2, projectId: 20, date: '2026-12-09' },
                { workerId: 2, projectId: null, title: '振休(午後)', date: '2026-12-09' },
            ],
        }));
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ workerName: '佐藤', halfDayLeave: '振休(午後)' });
    });

    it('当日と未来の日付は対象外（当日分は翌日から未提出になる）', () => {
        const list = buildUnsubmittedList(base({
            dates: ['2026-12-09', '2026-12-10', '2026-12-11'],
            assignments: [
                { workerId: 1, projectId: 10, date: '2026-12-09' },
                { workerId: 1, projectId: 10, date: '2026-12-10' },
                { workerId: 1, projectId: 10, date: '2026-12-11' },
            ],
        }));
        expect(list.map(r => r.date)).toEqual(['2026-12-09']);
    });

    it('today を渡さなければエラーにする（当日を判定に含めてしまわないため）', () => {
        expect(() => buildUnsubmittedList(base({ today: undefined }))).toThrow();
    });

    it('退職者は切り替えたときだけ含める（退職予定日が先ならまだ在籍）', () => {
        const assignments = [
            { workerId: 3, projectId: 10, date: '2026-12-09' },
            { workerId: 4, projectId: 10, date: '2026-12-09' },
        ];
        const hidden = buildUnsubmittedList(base({ assignments }));
        expect(hidden.map(r => r.workerName)).toEqual(['田中']);

        const shown = buildUnsubmittedList(base({ assignments, includeResigned: true }));
        expect(shown.map(r => [r.workerName, r.resigned])).toEqual([['鈴木', true], ['田中', false]]);
    });

    it('会社の休日・日曜の配置は休日出勤として未提出に含め、印を付ける', () => {
        const list = buildUnsubmittedList(base({
            dates: ['2026-12-06', '2026-12-09'], // 12/6 は日曜
            assignments: [
                { workerId: 1, projectId: 10, date: '2026-12-06' },
                { workerId: 1, projectId: 10, date: '2026-12-09' },
            ],
            companyHolidays: [{ date: '2026-12-09', description: null }],
        }));
        expect(list.map(r => [r.date, r.isHoliday])).toEqual([['2026-12-09', true], ['2026-12-06', true]]);
    });

    it('会社行事（会議）の日は休日扱いにしない', () => {
        const list = buildUnsubmittedList(base({
            assignments: [{ workerId: 1, projectId: 10, date: '2026-12-09' }],
            companyHolidays: [{ date: '2026-12-09', description: '会議' }],
        }));
        expect(list[0].isHoliday).toBe(false);
    });

    it('同じ日に複数の現場に配置されていれば現場をすべて出し、名前の無い現場はIDで出す', () => {
        const list = buildUnsubmittedList(base({
            assignments: [
                { workerId: 1, projectId: 10, date: '2026-12-09' },
                { workerId: 1, projectId: 10, date: '2026-12-09' },
                { workerId: 1, projectId: 99, date: '2026-12-09' },
            ],
        }));
        expect(list[0].projectNames).toEqual(['A現場', '現場ID 99']);
    });

    it('日付の新しい順、同じ日は作業員の並び順', () => {
        const list = buildUnsubmittedList(base({
            assignments: [
                { workerId: 2, projectId: 10, date: '2026-12-08' },
                { workerId: 1, projectId: 10, date: '2026-12-08' },
                { workerId: 1, projectId: 10, date: '2026-12-09' },
            ],
            dates: ['2026-12-08', '2026-12-09'],
        }));
        expect(list.map(r => `${r.date}:${r.workerName}`)).toEqual(['2026-12-09:山田', '2026-12-08:山田', '2026-12-08:佐藤']);
    });
});
