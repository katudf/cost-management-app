import { describe, it, expect } from 'vitest';
import { buildNextAssignment, formatDayLabel, shiftDate } from './nextAssignment';

const projects = [{ id: 1, name: '橋梁', actual_departure_time: '06:30:00' }, { id: 2, name: '倉庫' }];
const workers = [{ id: 10, name: '自分' }, { id: 11, name: '同僚' }, { id: 12, name: '別の人' }];
let nextId = 1;
const row = (workerId, date, projectId, title = null, assignment_order = 0) => ({ id: nextId++, workerId, date, projectId, title, assignment_order });
const build = (assignments, { tomorrow = '2026-12-23', holidays = [], from = '2026-12-23', to = '2027-01-05' } = {}) =>
    buildNextAssignment({ tomorrow, workerId: 10, workers, schedule: { from, to, assignments, holidays, projects } });

describe('buildNextAssignment', () => {
    it('明日の現場・会社出発・一緒の人を出し、次の現場は出さない', () => {
        const r = build([row(10, '2026-12-23', 1), row(11, '2026-12-23', 1), row(12, '2026-12-23', 2), row(10, '2026-12-24', 2)]);
        expect(r.tomorrow.items).toMatchObject([{ kind: 'site', name: '橋梁', departure: '06:30', mates: ['同僚'] }]);
        expect(r.next).toBeNull();
    });
    it('2件あるときは配置表の順。半日の休みと現場も両方出す', () => {
        const r = build([row(10, '2026-12-23', 2, null, 2), row(10, '2026-12-23', null, '有給(午前)', 1)]);
        expect(r.tomorrow.items.map(i => i.name)).toEqual(['有給(午前)', '倉庫']);
        expect(r.next).toBeNull();
    });
    describe('会社出発は、朝いちばんに向かう現場だけに出す', () => {
        const departures = (...rows) => build(rows.map(([projectId, title], i) => row(10, '2026-12-23', projectId, title, i))).tomorrow.items
            .filter(i => i.kind === 'site').map(i => i.departure);
        it('2つ目の現場には出さない', () => {
            expect(departures([1], [1])).toEqual(['06:30', null]);
            expect(departures([2], [1])).toEqual([null, null]);
        });
        it('午前か終日が休みの日は、並び順によらず出さない。午後の休みなら出す', () => {
            expect(departures([null, '有給(午前)'], [1])).toEqual([null]);
            expect(departures([1], [null, '振休(午前)'])).toEqual([null]);
            expect(departures([1], [null, '有給'])).toEqual([null]);
            expect(departures([null, '有給(午後)'], [1])).toEqual(['06:30']);
        });
        it('先に現場以外の予定があれば出さない', () => {
            expect(departures([null, '会議'], [1])).toEqual([null]);
            expect(departures([1], [null, '会議'])).toEqual(['06:30']);
        });
    });
    it('明日に現場が無ければ、次に現場がある日を出す（休みだけの日は飛ばす）', () => {
        const r = build([row(10, '2026-12-23', null, '休み'), row(10, '2026-12-24', null, '会社'), row(11, '2026-12-24', 1), row(10, '2026-12-25', 2)]);
        expect(r.tomorrow.items.map(i => i.name)).toEqual(['休み']);
        expect(r.next).toMatchObject({ date: '2026-12-25', items: [{ name: '倉庫', departure: null, mates: [] }] });
    });
    it('何も入っていない日は空。日曜と会社の休日は休業日、行事は休業日にしない', () => {
        expect(build([])).toEqual({ tomorrow: { date: '2026-12-23', items: [], isDayOff: false, event: null }, next: null });
        expect(build([], { tomorrow: '2026-12-27' }).tomorrow.isDayOff).toBe(true);
        expect(build([], { holidays: [{ date: '2026-12-23', description: null }] }).tomorrow).toMatchObject({ isDayOff: true, event: null });
        expect(build([], { holidays: [{ date: '2026-12-23', description: '会議' }] }).tomorrow).toMatchObject({ isDayOff: false, event: '会議' });
    });
    it('期間の外（古いキャッシュ・読み込み前）は null', () => {
        expect(build([], { from: '2026-12-01', to: '2026-12-14' })).toBeNull();
        expect(buildNextAssignment({ tomorrow: '2026-12-23', workerId: 10, schedule: null, workers })).toBeNull();
    });
    it('一覧に無い現場は名前不明と出す', () => {
        expect(build([row(10, '2026-12-23', 99)]).tomorrow.items[0].name).toBe('（現場名不明）');
    });
});

it('日付の計算と表示は年をまたげる', () => {
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(formatDayLabel('2027-01-01')).toBe('1/1（金）');
});
