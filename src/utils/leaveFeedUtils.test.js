import { describe, it, expect } from 'vitest';
import {
    groupLeaveFeed, leaveFeedMessage, leaveFeedDecider, formatLeaveFeedTime, readLeaveFeedSeenAt, writeLeaveFeedSeenAt,
    isNewLeaveFeedItem, latestLeaveFeedAt, LEAVE_FEED_KIND,
} from './leaveFeedUtils';

const row = (id, kind, date, extra = {}) => ({
    id, kind, occurred_at: '2026-12-18T05:05:00+00:00', request_id: id, group_id: null,
    worker_id: 1, worker_name: '田中 太郎', leave_date: date, part: 'full', decided_by_name: null, ...extra,
});

describe('お知らせを 1 件にまとめる（T2）', () => {
    it('同じまとまり・種類・時刻は 1 件。最初と最後の日で書く', () => {
        const items = groupLeaveFeed([
            row(2, 'requested', '2026-12-26', { group_id: 'g' }),
            row(1, 'requested', '2026-12-24', { group_id: 'g' }),
            row(3, 'requested', '2026-12-25', { group_id: 'g' }),
        ]);
        expect(items).toHaveLength(1);
        expect(leaveFeedMessage(items[0])).toBe('田中 太郎が12月24日〜12月26日の有給申請をしました');
    });

    it('同じまとまりでも時刻が違えば別の件。一部の日の取り下げはその日だけ', () => {
        const items = groupLeaveFeed([
            row(1, 'requested', '2026-12-24', { group_id: 'g' }),
            row(2, 'requested', '2026-12-25', { group_id: 'g' }),
            row(2, 'withdrawn', '2026-12-25', { group_id: 'g', occurred_at: '2026-12-18T06:00:00Z' }),
        ]);
        expect(items.map(leaveFeedMessage)).toEqual([
            '田中 太郎が12月25日の有給申請を取り下げました',
            '田中 太郎が12月24日〜12月25日の有給申請をしました',
        ]);
    });

    it('まとまりの許可は、日ごとに別々に決めても 1 件。時刻と決めた人は最後に決めた日', () => {
        const items = groupLeaveFeed([
            row(1, 'approved', '2026-12-24', { group_id: 'g', occurred_at: '2026-12-18T01:00:00Z', decided_by_name: '鈴木 次郎' }),
            row(3, 'approved', '2026-12-26', { group_id: 'g', occurred_at: '2026-12-18T03:00:00Z', decided_by_name: '佐藤 一郎' }),
            row(2, 'approved', '2026-12-25', { group_id: 'g', occurred_at: '2026-12-18T02:00:00Z', decided_by_name: '鈴木 次郎' }),
        ]);
        expect(items).toHaveLength(1);
        expect(leaveFeedMessage(items[0])).toBe('田中 太郎の12月24日〜12月26日の有給申請は許可されました');
        expect(items[0].occurredAt).toBe('2026-12-18T03:00:00Z');
        expect(leaveFeedDecider(items[0])).toBe('佐藤');
        expect(items[0].eventIds.sort()).toEqual([1, 2, 3]);
    });

    it('まとまりの無い申請は、時刻が同じでも申請ごと。半日は（午前）（午後）', () => {
        const items = groupLeaveFeed([
            row(1, 'approved', '2026-12-24', { part: 'am', decided_by_name: '佐藤 一郎' }),
            row(2, 'rejected', '2026-12-25', { part: 'pm', worker_name: '鈴木 次郎' }),
        ]);
        expect(items).toHaveLength(2);
        const byKind = Object.fromEntries(items.map(i => [i.kind, i]));
        expect(leaveFeedMessage(byKind.approved)).toBe('田中 太郎の12月24日（午前）の有給申請は許可されました');
        expect(leaveFeedMessage(byKind.rejected)).toBe('鈴木 次郎の12月25日（午後）の有給申請は却下されました');
        expect(leaveFeedDecider(byKind.approved)).toBe('佐藤');
        expect(leaveFeedDecider(byKind.rejected)).toBe('事務所');
    });

    it('取り下げ・取り消しには決めた人を付けない', () => {
        const [item] = groupLeaveFeed([row(1, 'cancelled', '2026-12-24', { decided_by_name: '佐藤 一郎' })]);
        expect(leaveFeedMessage(item)).toBe('田中 太郎の12月24日の有給申請は取り消されました');
        expect(leaveFeedDecider(item)).toBeNull();
        expect(item.kind).toBe(LEAVE_FEED_KIND.CANCELLED);
    });
});

describe('日時と「新」（T4・T5）', () => {
    it('日本時間で「12/18 14:05」', () => {
        expect(formatLeaveFeedTime('2026-12-18T05:05:00+00:00')).toBe('12/18 14:05');
        expect(formatLeaveFeedTime('2026-12-31T15:00:00Z')).toBe('1/1 00:00');
    });

    it('前回見た時刻より後だけ「新」。初めての端末では付けない', () => {
        const item = { occurredAt: '2026-12-18T05:05:00+00:00' };
        expect(isNewLeaveFeedItem(item, '2026-12-18T05:00:00.000Z')).toBe(true);
        expect(isNewLeaveFeedItem(item, '2026-12-18T05:05:00.000Z')).toBe(false);
        expect(isNewLeaveFeedItem(item, null)).toBe(false);
    });

    it('見た時刻は人ごとに残し、最も新しい出来事の時刻にする', () => {
        const store = new Map();
        const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
        expect(readLeaveFeedSeenAt(4, storage)).toBeNull();
        const latest = latestLeaveFeedAt([{ occurredAt: '2026-12-18T05:05:00+00:00' }, { occurredAt: '2026-12-18T06:00:00+00:00' }]);
        writeLeaveFeedSeenAt(4, latest, storage);
        expect(readLeaveFeedSeenAt(4, storage)).toBe('2026-12-18T06:00:00.000Z');
        expect(readLeaveFeedSeenAt(5, storage)).toBeNull();
        expect(latestLeaveFeedAt([])).toBeNull();
    });
});
