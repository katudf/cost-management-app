import { describe, it, expect } from 'vitest';
import {
    readLeaveNoticeSeenAt, writeLeaveNoticeSeenAt, unseenLeaveResults, summarizeLeaveNotices, latestDecidedAt, LEAVE_NOTICE_INITIAL_DAYS,
} from './leaveNoticeUtils';

const memoryStorage = () => {
    const map = new Map();
    return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v) };
};

describe('結果を見た時刻', () => {
    it('無ければ初めの日数だけ前、開いたら見た結果の最も新しい時刻', () => {
        const storage = memoryStorage();
        const now = new Date('2026-12-18T00:00:00Z');
        expect(readLeaveNoticeSeenAt(1, now, storage))
            .toBe(new Date(now.getTime() - LEAVE_NOTICE_INITIAL_DAYS * 86400000).toISOString());
        writeLeaveNoticeSeenAt(1, '2026-12-18T09:00:00+09:00', storage);
        expect(readLeaveNoticeSeenAt(1, new Date(), storage)).toBe('2026-12-18T00:00:00.000Z');
        writeLeaveNoticeSeenAt(1, null, storage);
        expect(readLeaveNoticeSeenAt(1, new Date(), storage)).toBe('2026-12-18T00:00:00.000Z');
        expect(readLeaveNoticeSeenAt(2, now, storage)).not.toBe('2026-12-18T00:00:00.000Z');
    });
});

describe('まだ見ていない結果', () => {
    const seenAt = '2026-12-10T00:00:00.000Z';
    const r = (status, decidedAt, over = {}) => ({ status, decided_at: decidedAt, cancelled_by: null, ended_by_removal: false, ...over });
    it('見たあとの承認・却下と、ほかの人の取り消しだけを数える', () => {
        const rows = [
            r('approved', '2026-12-11T00:00:00Z'),
            r('rejected', '2026-12-12T00:00:00Z'),
            r('approved', '2026-12-09T00:00:00Z'),
            r('cancelled', '2026-12-13T00:00:00Z', { cancelled_by: 'office' }),
            r('cancelled', '2026-12-13T00:00:00Z', { cancelled_by: 'me' }),
            r('cancelled', '2026-12-13T00:00:00Z', { cancelled_by: 'office', ended_by_removal: true }),
            r('withdrawn', '2026-12-13T00:00:00Z'),
            r('pending', null),
        ];
        expect(unseenLeaveResults(rows, seenAt, 'me')).toHaveLength(3);
    });

    it('時刻の書き方が違っても時刻の値で比べる（DB の +00:00・+09:00、マイクロ秒）', () => {
        const seen = '2026-12-18T00:00:00.123Z';
        expect(unseenLeaveResults([r('approved', '2026-12-18T09:00:00.123456+09:00')], seen, 'me')).toHaveLength(0);
        expect(unseenLeaveResults([r('approved', '2026-12-18T09:00:01+09:00')], seen, 'me')).toHaveLength(1);
        expect(unseenLeaveResults([r('approved', '2026-12-17T23:59:59+00:00')], seen, 'me')).toHaveLength(0);
    });

    it('見たことにする時刻は、結果のうち最も新しい決めた時刻', () => {
        expect(latestDecidedAt([r('approved', '2026-12-11T00:00:00+00:00'), r('rejected', '2026-12-12T09:00:00+09:00'), r('approved', null)]))
            .toBe('2026-12-12T00:00:00.000Z');
        expect(latestDecidedAt([])).toBeNull();
    });
});

describe('目印の中身', () => {
    it('自分が決める承認待ちと結果を足す（事務所が代わりに決める分は数えない）', () => {
        expect(summarizeLeaveNotices({ queue: [{ proxy: false }, { proxy: true }], results: [{}, {}] }))
            .toEqual({ approvals: 1, results: 2, total: 3, label: 'あなたが決める承認待ち 1件・有給の承認の結果 2件' });
        expect(summarizeLeaveNotices({ queue: [], results: [] }).total).toBe(0);
    });
});
