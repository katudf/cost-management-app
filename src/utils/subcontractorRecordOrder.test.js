import { describe, it, expect } from 'vitest';
import { sortSubcontractorRecords, keepSubcontractorRecordOrder } from './subcontractorRecordOrder';

const rec = (id, date, created_at = '2026-01-01T00:00:00Z') => ({ id, date, created_at });
const ids = (records) => records.map(r => r.id);

describe('sortSubcontractorRecords', () => {
    it('日付の昇順に並べる', () => {
        const records = [rec('c', '2026-10-20'), rec('a', '2026-10-13'), rec('b', '2026-10-15')];
        expect(ids(sortSubcontractorRecords(records))).toEqual(['a', 'b', 'c']);
    });

    it('同じ日付なら作成日時の順にする（id は UUID で順番にならないため）', () => {
        const records = [
            rec('f0', '2026-09-25', '2026-09-25T05:00:00Z'),
            rec('0a', '2026-09-25', '2026-09-25T04:00:00Z'),
        ];
        expect(ids(sortSubcontractorRecords(records))).toEqual(['0a', 'f0']);
    });

    it('元の配列を変えない・空でも動く', () => {
        const records = [rec('b', '2026-10-15'), rec('a', '2026-10-13')];
        sortSubcontractorRecords(records);
        expect(ids(records)).toEqual(['b', 'a']);
        expect(sortSubcontractorRecords(undefined)).toEqual([]);
    });
});

describe('keepSubcontractorRecordOrder', () => {
    it('前回の順番が無ければ日付の昇順に並べる', () => {
        const result = keepSubcontractorRecordOrder([rec('b', '2026-10-15'), rec('a', '2026-10-13')], null);
        expect(ids(result.records)).toEqual(['a', 'b']);
        expect(result.ids).toEqual(['a', 'b']);
    });

    it('日付を書き換えても行を動かさない', () => {
        const first = keepSubcontractorRecordOrder([rec('a', '2026-10-13'), rec('b', '2026-10-15')], null);
        // a の日付を b より後ろにする（入力の途中の値も含む）
        const edited = [rec('a', '2026-12-31'), rec('b', '2026-10-15')];
        expect(ids(keepSubcontractorRecordOrder(edited, first.ids).records)).toEqual(['a', 'b']);
        const typing = [rec('a', '0002-10-13'), rec('b', '2026-10-15')];
        expect(ids(keepSubcontractorRecordOrder(typing, first.ids).records)).toEqual(['a', 'b']);
    });

    it('あとから増えた行は、日付にかかわらず最下行に足す', () => {
        const first = keepSubcontractorRecordOrder([rec('a', '2026-10-13'), rec('b', '2026-12-31')], null);
        const withNew = [rec('new', '2026-12-10'), rec('a', '2026-10-13'), rec('b', '2026-12-31')];
        expect(ids(keepSubcontractorRecordOrder(withNew, first.ids).records)).toEqual(['a', 'b', 'new']);
    });

    it('消えた行は飛ばす', () => {
        const first = keepSubcontractorRecordOrder([rec('a', '2026-10-13'), rec('b', '2026-10-15')], null);
        expect(ids(keepSubcontractorRecordOrder([rec('b', '2026-10-15')], first.ids).records)).toEqual(['b']);
    });
});
