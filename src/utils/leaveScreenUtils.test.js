import { describe, it, expect } from 'vitest';
import {
    leaveSelfDateRange, isLeaveDateEditable, lockedLeaveParts, evaluateLeaveChange, orphanPendingRequests, buildLeaveList, describeRequestOrigin,
    requestOriginText, isLeaveUnrestrictedRole, leaveListFrom,
    datesBetween, formatLeaveRange, rangeInputError, buildRangePreview, summarizeRangeSelection, RANGE_DAY_STATE,
    groupEntries, groupLeaveList, summarizeLeaveGroup, formatGroupCounts, groupAvailableDays, cancellableGroupItems,
} from './leaveScreenUtils';

const TODAY = '2026-12-17';

describe('作業員本人が選べる日（G9）', () => {
    it('過去 60 日から 1 年先まで', () => {
        expect(leaveSelfDateRange(TODAY)).toEqual({ min: '2026-10-18', max: '2027-12-17' });
        expect(leaveListFrom(TODAY)).toBe('2026-10-18');
        expect(isLeaveDateEditable('2026-10-18', TODAY, false)).toBe(true);
        expect(isLeaveDateEditable('2026-10-17', TODAY, false)).toBe(false);
        expect(isLeaveDateEditable('2027-12-18', TODAY, false)).toBe(false);
    });
    it('事務・代理入力は制限しない。日付が空なら直せない', () => {
        expect(isLeaveDateEditable('2020-01-01', TODAY, true)).toBe(true);
        expect(isLeaveDateEditable('', TODAY, true)).toBe(false);
        expect(isLeaveUnrestrictedRole('office')).toBe(true);
        expect(isLeaveUnrestrictedRole('worker')).toBe(false);
    });
});

describe('承認済みの有給の固定（G6）', () => {
    const approved = (leave_date, part = 'full') => [{ leave_date, part, status: 'approved' }];
    it('当日以後は承認済みの時間帯だけ固定し、前日までは固定しない', () => {
        expect(lockedLeaveParts(TODAY, approved(TODAY), TODAY, false)).toEqual(['full']);
        expect(lockedLeaveParts('2026-12-10', approved('2026-12-10', 'am'), TODAY, false)).toEqual(['am']);
        expect(lockedLeaveParts('2026-12-18', approved('2026-12-18'), TODAY, false)).toEqual([]);
    });
    it('承認待ちだけの日と、事務・代理入力は固定しない', () => {
        expect(lockedLeaveParts(TODAY, [{ leave_date: TODAY, part: 'full', status: 'pending' }], TODAY, false)).toEqual([]);
        expect(lockedLeaveParts(TODAY, approved(TODAY), TODAY, true)).toEqual([]);
    });
});

describe('1 日分の入力の判定（残り・固定）', () => {
    const base = { date: '2026-12-24', today: TODAY, unrestricted: false };
    const row = (id, title) => ({ id, title });
    it('今日以後は残りが足りなければ止め、過ぎた日は止めない', () => {
        const future = evaluateLeaveChange({ ...base, entries: [{ title: '有給' }], savedRows: [], requests: [], available: 0.5 });
        expect(future).toMatchObject({ newPaidDays: 1, paidShort: true, blockedByBalance: true });
        const past = evaluateLeaveChange({ ...base, date: '2026-12-10', entries: [{ title: '有給' }], savedRows: [], requests: [], available: 0 });
        expect(past).toMatchObject({ paidShort: true, blockedByBalance: false });
    });
    it('承認済みの終日を半日に変えるときは、取り消しで戻る 1 日を残りに足して比べる', () => {
        const r = evaluateLeaveChange({
            ...base, entries: [{ title: '有給(午前)' }], savedRows: [row(1, '有給')],
            requests: [{ id: 9, assignment_id: 1, leave_date: base.date, part: 'full', status: 'approved' }], available: 0,
        });
        expect(r).toMatchObject({ newPaidDays: 0.5, availableForChange: 1, paidShort: false, blockedByBalance: false });
    });
    it('承認待ちの入れ替えも戻し、保存済みと同じ行は新しく数えない', () => {
        const r = evaluateLeaveChange({
            ...base, entries: [{ title: '有給(午前)' }, { title: '有給(午後)' }], savedRows: [row(1, '有給(午前)')],
            requests: [{ id: 9, assignment_id: 1, leave_date: base.date, part: 'am', status: 'pending' }], available: 0,
        });
        expect(r).toMatchObject({ newPaidDays: 0.5, availableForChange: 0, blockedByBalance: true });
    });
    it('残りが読めなければ止めない。半日の固定は fullyLocked にしない', () => {
        expect(evaluateLeaveChange({ ...base, entries: [{ title: '有給' }], savedRows: [], requests: [], available: null }).blockedByBalance).toBe(false);
        const half = evaluateLeaveChange({
            ...base, date: TODAY, entries: [{ title: '有給(午前)' }, { title: '振休(午後)' }], savedRows: [row(1, '有給(午前)')],
            requests: [{ id: 9, assignment_id: 1, leave_date: TODAY, part: 'am', status: 'approved' }], available: 0,
        });
        expect(half).toMatchObject({ lockedParts: ['am'], fullyLocked: false, blockedByBalance: false });
    });
});

describe('配置表に行のない承認待ち', () => {
    it('行に結びついた申請と、同じ時間帯の有給の行がある申請は除く', () => {
        const requests = [
            { id: 1, assignment_id: null, leave_date: '2026-12-24', part: 'am', status: 'pending' },
            { id: 2, assignment_id: 5, leave_date: '2026-12-24', part: 'pm', status: 'pending' },
            { id: 3, assignment_id: null, leave_date: '2026-12-24', part: 'full', status: 'approved' },
        ];
        expect(orphanPendingRequests(requests, [{ id: 5, title: '有給(午後)' }]).map(r => r.id)).toEqual([1]);
        expect(orphanPendingRequests(requests, [{ id: 6, title: '有給(午前)' }, { id: 5, title: '有給(午後)' }])).toEqual([]);
    });
});

describe('自分の休みの一覧（G5）', () => {
    const rows = [
        { id: 1, date: '2026-12-20', title: '有給(午前)', substitute_for_date: null },
        { id: 2, date: '2026-12-20', title: '振休(午後)', substitute_for_date: '2026-12-13' },
        { id: 3, date: '2026-12-01', title: '有給', substitute_for_date: null },
        { id: 4, date: '2026-12-25', title: '有給', substitute_for_date: null },
        { id: 5, date: '2026-11-20', title: '有給', substitute_for_date: null },
    ];
    const requests = [
        { id: 10, assignment_id: 1, leave_date: '2026-12-20', part: 'am', status: 'pending' },
        { id: 11, assignment_id: 3, leave_date: '2026-12-01', part: 'full', status: 'approved' },
        // 行の結びつきが切れていても、同じ日・同じ時間帯の申請を使う
        { id: 12, assignment_id: null, leave_date: '2026-12-25', part: 'full', status: 'approved' },
        // 配置表に行のない承認待ち（以前の事前の申請）も出す
        { id: 15, assignment_id: null, leave_date: '2026-12-28', part: 'pm', status: 'pending' },
        // 却下: 重なる休みが無い日だけ出す
        { id: 13, leave_date: '2026-12-05', part: 'pm', status: 'rejected', steps: [] },
        { id: 14, leave_date: '2026-12-20', part: 'am', status: 'rejected', steps: [] },
    ];
    const list = buildLeaveList(rows, requests, TODAY);

    it('これからの休みは日付の昇順、過去は降順。同じ日は終日・午前・午後の順', () => {
        expect(list.upcoming.map(i => `${i.date}/${i.title}`)).toEqual(['2026-12-20/有給(午前)', '2026-12-20/振休(午後)', '2026-12-25/有給', '2026-12-28/有給(午後)']);
        expect(list.past.map(i => i.date)).toEqual(['2026-12-05', '2026-12-01', '2026-11-20']);
    });
    it('有給は申請の状態、振休は登録済み、申請の無い以前の記録はそのように出す', () => {
        const status = Object.fromEntries([...list.upcoming, ...list.past].map(i => [i.key, i.status]));
        expect(status).toEqual({
            'row-1': 'pending', 'row-2': 'registered', 'row-4': 'approved', 'request-15': 'pending',
            'rejected-13': 'rejected', 'row-3': 'approved', 'row-5': 'no_request',
        });
        expect(list.upcoming[1].substituteForDate).toBe('2026-12-13');
    });
});

describe('承認者に見せる事前／事後と代理（G8）', () => {
    it('申請した日（日本時間）が休む日より前なら事前、当日以後なら事後', () => {
        expect(describeRequestOrigin({ leave_date: '2026-12-20', created_at: '2026-12-19T14:59:00Z', source: 'daily_report' }).timing).toBe('事前');
        // 日本時間では 12/20 0:00
        expect(describeRequestOrigin({ leave_date: '2026-12-20', created_at: '2026-12-19T15:00:00Z', source: 'daily_report' }).timing).toBe('事後（急な休み）');
    });
    it('代理で入れた分は入れた人の名前を出す（名前が無ければ事務所）', () => {
        expect(requestOriginText({ leave_date: '2026-12-20', created_at: '2026-12-01T00:00:00Z', source: 'admin', requested_by_name: '佐藤' }))
            .toBe('事前・代理（佐藤 さんが入力）');
        expect(requestOriginText({ leave_date: '2026-12-01', created_at: '2026-12-02T00:00:00Z', source: 'admin' }))
            .toBe('事後（急な休み）・代理（事務所が入力）');
        expect(requestOriginText({ leave_date: '2026-12-20', created_at: '2026-12-01T00:00:00Z', source: 'advance' })).toBe('事前');
    });
});

describe('期間でまとめて入れる有給（§12）', () => {
    it('期間の日と、見せ方', () => {
        expect(datesBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
        expect(datesBetween('2026-12-30', '2026-12-29')).toEqual([]);
        expect(formatLeaveRange('2026-12-24', '2026-12-29')).toBe('12/24(木)〜12/29(火)');
        expect(formatLeaveRange('2026-12-24', '2026-12-24')).toBe('12/24(木)');
    });

    it('期間の入力の誤り: 並び・31 日まで・本人の日付の範囲（事務所は範囲を問わない）', () => {
        expect(rangeInputError('', '2026-12-24', TODAY, false)).toContain('始めの日と終わりの日');
        expect(rangeInputError('2026-12-24', '2026-12-23', TODAY, false)).toContain('後にしてください');
        expect(rangeInputError('2026-12-01', '2026-12-31', TODAY, false)).toBeNull();
        expect(rangeInputError('2026-12-01', '2027-01-01', TODAY, false)).toContain('31 日まで');
        expect(rangeInputError('2026-10-17', '2026-10-20', TODAY, false)).toContain('事務所に連絡');
        expect(rangeInputError('2026-10-17', '2026-10-20', TODAY, true)).toBeNull();
        expect(rangeInputError('2026-01-01', '2026-03-01', TODAY, true)).toContain('31 日まで');
    });

    it('1 日ずつの一覧: 日曜・会社の休日は外し、休みの入った日は中身を出して変えない（行事は休みではない）', () => {
        const preview = buildRangePreview({
            from: '2026-12-24', to: '2026-12-29',
            holidays: [{ date: '2026-12-26', description: null }, { date: '2026-12-28', description: '会議' }],
            rows: [{ id: 5, date: '2026-12-25', title: '有給(午前)' }],
            requests: [{ id: 9, assignment_id: 5, leave_date: '2026-12-25', part: 'am', status: 'approved' }],
        });
        expect(preview.map(d => d.state)).toEqual([
            RANGE_DAY_STATE.PAID, RANGE_DAY_STATE.EXISTING, RANGE_DAY_STATE.HOLIDAY, RANGE_DAY_STATE.HOLIDAY,
            RANGE_DAY_STATE.PAID, RANGE_DAY_STATE.PAID,
        ]);
        expect(preview[1].note).toBe('有給(午前)・承認済み');
        const sel = summarizeRangeSelection(preview, new Set(['2026-12-28']), TODAY);
        expect(sel).toEqual({ selected: ['2026-12-24', '2026-12-29'], futureCount: 2, firstFuture: '2026-12-24' });
        // 過ぎた日は残りと比べる日数に入れない
        const past = buildRangePreview({ from: '2026-12-15', to: '2026-12-18' });
        expect(summarizeRangeSelection(past, new Set(), TODAY)).toEqual({
            selected: ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'], futureCount: 2, firstFuture: '2026-12-17',
        });
    });

    it('同じまとめ番号が 2 件以上あるものだけを、最初の 1 件の位置にまとめる', () => {
        const list = [{ id: 1, g: 'a' }, { id: 2, g: null }, { id: 3, g: 'a' }, { id: 4, g: 'b' }];
        const entries = groupEntries(list, x => x.g, x => `k${x.id}`);
        expect(entries.map(e => e.type)).toEqual(['group', 'item', 'item']);
        expect(entries[0].items.map(x => x.id)).toEqual([1, 3]);
        expect(entries[2]).toEqual({ type: 'item', key: 'k4', item: { id: 4, g: 'b' } });
    });

    it('自分の休みの一覧: 今日をまたぐまとまりは「これから」に置く', () => {
        const item = (id, date, g) => ({ key: `row-${id}`, date, part: 'full', status: 'approved', request: { group_id: g, days: 1 } });
        const grouped = groupLeaveList({
            upcoming: [item(2, '2026-12-17', 'a'), item(3, '2026-12-18', 'a'), item(4, '2026-12-25', null)],
            past: [item(1, '2026-12-16', 'a'), item(0, '2026-12-01', 'b')],
        }, TODAY);
        expect(grouped.upcoming.map(e => e.type)).toEqual(['group', 'item']);
        expect(grouped.upcoming[0].items.map(i => i.date)).toEqual(['2026-12-16', '2026-12-17', '2026-12-18']);
        // 1 件しかないまとまりは 1 日の行のまま
        expect(grouped.past).toEqual([{ type: 'item', key: 'row-0', item: item(0, '2026-12-01', 'b') }]);
    });

    it('まとまりの見出し・使える残り・取りやめられる日', () => {
        const items = [
            { date: '2026-12-16', request: { status: 'approved', days: 1 } },
            { date: '2026-12-17', request: { status: 'approved', days: 1 } },
            { date: '2026-12-18', request: { status: 'approved', days: 1 } },
            { date: '2026-12-21', request: { status: 'pending', days: 1 } },
        ];
        const summary = summarizeLeaveGroup(items, i => i.date, i => i.request.status, i => i.request.days);
        expect(summary.from).toBe('2026-12-16');
        expect(summary.to).toBe('2026-12-21');
        expect(summary.days).toBe(4);
        expect(formatGroupCounts(summary.counts, { pending: '承認待ち', approved: '承認済み' })).toBe('承認待ち 1・承認済み 3');
        // 本人: 今日以前の承認済みは取りやめられない。事務所はすべて
        expect(cancellableGroupItems(items, TODAY, false).map(i => i.date)).toEqual(['2026-12-18', '2026-12-21']);
        expect(cancellableGroupItems(items, TODAY, true)).toHaveLength(4);
        // 1 件ごとの残りはほかの承認待ちを引いているので、まとまりのほかの日を戻す
        expect(groupAvailableDays([{ available_days: 1, days: 1 }, { available_days: 1, days: 1 }, { available_days: 1, days: 1 }])).toBe(3);
    });
});
