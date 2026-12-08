import { describe, it, expect } from 'vitest';
import { buildWorkerReportModel } from './workerReportModel';

const DAYS = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];
const rec = (date, pid, start, end, name, extra = {}) => ({
    date, project_id: pid, start_time: start, end_time: end, hours: 2,
    ProjectTasks: { projectId: pid, name }, ...extra,
});
const build = (recordsData, extra = {}) => buildWorkerReportModel({
    workerName: '佐藤', days: DAYS, recordsData,
    projects: [{ id: 1, siteName: '現場A' }, { id: 2, siteName: '現場B' }],
    subcontractorsData: [], ...extra,
});

describe('buildWorkerReportModel', () => {
    it('時間帯を開始時刻の昇順に並べ、作業内容も同じ順で 1 行ずつ対応させる', () => {
        const model = build([
            rec('2026-11-21', 1, '14:00:00', '17:30:00', '全体会議'),
            rec('2026-11-21', 1, '08:00:00', '12:00:00', '工事部会議'),
            rec('2026-11-21', 1, '12:00:00', '14:00:00', '社内業務'),
            rec('2026-11-21', 1, '12:00:00', '14:00:00', '清掃'),
        ]);
        const cell = model.siteRows[0][5];
        expect(cell.kind).toBe('work');
        expect(cell.timeLines).toEqual(['08:00 〜 12:00', '12:00 〜 14:00', '14:00 〜 17:30']);
        expect(cell.contentLines).toEqual(['工事部会議', '社内業務、清掃', '全体会議']);
    });

    it('時間の無い作業は最後の行に回す', () => {
        const model = build([
            rec('2026-11-16', 1, null, null, '片付け'),
            rec('2026-11-16', 1, '08:00:00', '12:00:00', '塗装', { note: '2回目' }),
        ]);
        const cell = model.siteRows[0][0];
        expect(cell.timeLines).toEqual(['08:00 〜 12:00', '']);
        expect(cell.contentLines).toEqual(['塗装(2回目)', '片付け']);
    });

    it('時間が 1 つも無ければ時間の行は空', () => {
        const model = build([rec('2026-11-16', 1, null, null, '片付け')]);
        expect(model.siteRows[0][0].timeLines).toEqual([]);
    });

    it('現場ごとに現場①②に分け、作業の無い欄は empty', () => {
        const model = build([
            rec('2026-11-17', 1, '08:00:00', '12:00:00', '塗装'),
            rec('2026-11-17', 2, '13:00:00', '17:00:00', 'ケレン'),
        ]);
        expect(model.siteRows[0][1].siteName).toBe('現場A');
        expect(model.siteRows[1][1].siteName).toBe('現場B');
        expect(model.siteRows[2][1]).toEqual({ kind: 'empty' });
    });

    it('日付の見出し・協力会社・日計を組み立てる', () => {
        const model = build(
            [rec('2026-11-16', 1, '08:00:00', '17:00:00', '塗装', { hours: 7.5 })],
            { subcontractorsData: [{ date: '2026-11-16', company_name: '協力A', worker_count: 0 }] },
        );
        expect(model.reiwaYear).toBe(8);
        expect(model.dayHeaders[0]).toEqual({ date: '11/16', dow: '(月)' });
        expect(model.subcontractorRows[0][0]).toEqual({ name: '協力A', count: 0 });
        expect(model.subcontractorRows[1][0]).toBeNull();
        expect(model.dailyTotals[0]).toMatch(/^7\.5h（.+人工）$/);
        expect(model.dailyTotals[1]).toBe('');
    });

    it('作業手当: 手当対象作業の時間と承認者を出す', () => {
        const model = build(
            [rec('2026-11-17', 1, '08:00:00', '12:00:00', 'ブラスト', { work_allowance: true, hours: 4 })],
            { workAllowanceApprovals: [{ project_id: 1, date: '2026-11-17', status: 'approved', approved_by: '山田' }] },
        );
        expect(model.allowance[1]).toEqual({ lines: ['ブラスト 4.0h'], approverName: '山田' });
    });
});

describe('buildWorkerReportModel 出発時間（新しい様式）', () => {
    const departure = { date: '2026-11-16', project_id: 2, departure_time: '06:00:00', travel_hours: 2, early_ok_hours: 1.58, early_unapproved_hours: 0.42 };

    it('現場①の出発時間の欄に会社を出た時刻を出す（時の先頭の 0 は付けない）', () => {
        const model = build([rec('2026-11-16', 2, '08:00:00', '10:00:00', '塗装')], { departures: [departure] });
        expect(model.departureTimes).toEqual(['6:00', '', '', '', '', '', '']);
    });

    it('出発先の現場を現場①に置く', () => {
        const model = build([
            rec('2026-11-16', 1, '13:00:00', '15:00:00', '片付け'),
            rec('2026-11-16', 2, '08:00:00', '10:00:00', '塗装'),
        ], { departures: [departure] });
        expect(model.siteRows[0][0].siteName).toBe('現場B');
        expect(model.siteRows[1][0].siteName).toBe('現場A');
    });

    it('備考の時間・人工に移動時間を足す', () => {
        const model = build([rec('2026-11-16', 2, '08:00:00', '10:00:00', '塗装')], { departures: [departure] });
        // 作業 2h + 移動 2h
        expect(model.dailyTotals[0]).toBe('4.0h（0.5人工）');
    });

    it('作業手当欄には早出を出さず、承認が要る分を残業として出す', () => {
        const model = build([rec('2026-11-16', 2, '08:00:00', '10:00:00', '塗装', { overtime_hours: 0 })], { departures: [departure] });
        expect(model.allowance[0].lines).toEqual(['残業 0.4H（未承認）']);
    });

    it('出発時間が無ければ欄は空で、並びも変えない', () => {
        const model = build([rec('2026-11-16', 1, '08:00:00', '10:00:00', '塗装')]);
        expect(model.departureTimes.every(t => t === '')).toBe(true);
        expect(model.siteRows[0][0].siteName).toBe('現場A');
    });
});

describe('buildWorkerReportModel 休憩変更（備考）', () => {
    it('日計のある日だけ、標準と違う休憩を備考に添える', () => {
        const model = build([
            rec('2026-11-16', 1, '08:00:00', '17:30:00', '塗装'),
            rec('2026-11-17', 1, '08:00:00', '17:30:00', '塗装'),
        ], {
            breakSettings: [
                { date: '2026-11-16', break_durations: [0, 30, 30] },
                { date: '2026-11-17', break_durations: [30, 60, 30] },
                { date: '2026-11-18', break_durations: [0, 0, 0] },
            ],
        });
        expect(model.breakNotes[0]).toBe('休憩変更：10時なし・昼30分');
        expect(model.breakNotes[1]).toBe('');
        expect(model.breakNotes[2]).toBe('');
        expect(model.breakNotes).toHaveLength(7);
    });

    it('休憩設定が無ければ空', () => {
        const model = build([rec('2026-11-16', 1, '08:00:00', '12:00:00', '塗装')]);
        expect(model.breakNotes.every(n => n === '')).toBe(true);
    });
});

describe('buildWorkerReportModel 休憩変更（作業時刻に効いた分だけ）', () => {
    it('作業時刻と重ならない休憩の変更は出さない（午前だけの日の昼休憩の短縮など）', () => {
        const model = build([rec('2026-11-16', 1, '08:00:00', '12:00:00', '塗装')], {
            breakSettings: [{ date: '2026-11-16', break_durations: [0, 30, 0] }],
        });
        expect(model.breakNotes[0]).toBe('休憩変更：10時なし');
    });

    it('時刻の無い記録だけの日は出さない', () => {
        const model = build([rec('2026-11-16', 1, null, null, '片付け')], {
            breakSettings: [{ date: '2026-11-16', break_durations: [0, 0, 0] }],
        });
        expect(model.dailyTotals[0]).not.toBe('');
        expect(model.breakNotes[0]).toBe('');
    });
});
