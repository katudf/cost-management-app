import { describe, expect, it } from 'vitest';
import { addToQueue, currentScreen, removeSent, scrub, shouldLog } from './errorLog';
import { CLIENT_ERROR_KIND as KIND } from '../utils/constants';

describe('scrub', () => {
    it('鍵・メール・共有キー・入力した値・名前を落とす', () => {
        const text = scrub('eyJhbGci.eyJzdWIi.abc-_1 taro@example.com https://x.jp/schedule.html?key=secret 「田中」 09012345678', 500);
        ['eyJ', 'example.com', 'secret', '田中', '09012345678'].forEach((word) => expect(text).not.toContain(word));
        expect(scrub('invalid input syntax for type integer: "田中"', 500)).toBe('invalid input syntax for type integer: …');
    });
    it('スタックのファイル名と行は残し、入れられない文字を落として長さを切る', () => {
        expect(scrub('at a (https://x.jp/assets/a.js:12:34)', 100)).toBe('at a (https://x.jp/assets/a.js:12:34)');
        expect(scrub('a\u0000b', 10)).toBe('ab');
        expect(scrub('あ'.repeat(20), 5)).toHaveLength(5);
        expect(scrub(undefined, 5)).toBe('');
        expect(scrub('あ😀', 2)).toBe('あ'); // 絵文字の途中で切れた片割れは残さない
        expect(scrub('あ😀', 3)).toBe('あ😀');
    });
});

describe('shouldLog', () => {
    it('通信の失敗・更新による読み直し・利用者向けの理由は残さない', () => {
        [new TypeError('Failed to fetch'), new TypeError('Load failed'), new Error('Failed to fetch dynamically imported module: x'),
            { code: '22023', message: 'この申請は承認待ちではありません。' }, { code: 'invalid_credentials', message: 'Invalid login credentials' },
            new Error('ResizeObserver loop completed'), 'ただの文字', null]
            .forEach((error) => expect(shouldLog(error, KIND.HANDLED)).toBe(false));
    });
    it('日本語に包み直したエラーは、元のエラーで決める', () => {
        const wrap = (cause) => new Error('サーバーで問題が起きています', { cause });
        expect(shouldLog(wrap({ message: 'Edge Function returned a non-2xx status code' }), KIND.HANDLED)).toBe(true);
        expect(shouldLog(wrap(new TypeError('Failed to fetch')), KIND.HANDLED)).toBe(false);
    });
    it('不具合と DB のエラーは残す。画面が止まったときは日本語の文でも残す', () => {
        expect(shouldLog(new TypeError('x is undefined'), KIND.HANDLED)).toBe(true);
        expect(shouldLog({ code: '42501', message: 'permission denied for table x' }, KIND.HANDLED)).toBe(true);
        expect(shouldLog(new Error('想定外です'), KIND.CRASH)).toBe(true);
    });
});

const entry = (over) => ({ at: '2026-12-26T01:00:00.000Z', uid: 'a', kind: KIND.HANDLED, screen: 'worker', code: 'TypeError', message: 'x', context: '保存', n: 1, ...over });

describe('addToQueue', () => {
    it('同じエラーは回数を増やし、人が違えば分ける', () => {
        const queue = addToQueue(addToQueue(addToQueue([], entry()), entry()), entry({ uid: 'b' }));
        expect(queue.map((q) => q.n)).toEqual([2, 1]);
    });
    it('同じエラーが続けて届いたら 1 回と数え、重い種別にする', () => {
        const queue = addToQueue(addToQueue([], entry()), entry({ kind: KIND.CRASH, context: 'at Foo' }), true);
        expect(queue).toEqual([entry({ kind: KIND.CRASH, context: 'at Foo' })]);
    });
    it('20 件を超えたら古いものから捨てる', () => {
        let queue = [];
        for (let i = 0; i < 25; i += 1) queue = addToQueue(queue, entry({ message: `m${i}` }));
        expect(queue).toHaveLength(20);
        expect(queue[0].message).toBe('m5');
    });
});

describe('removeSent', () => {
    it('送った分だけを除き、送っている間に増えた分は残す', () => {
        const sent = [entry({ n: 2 }), entry({ message: 'y' })];
        const now = [entry({ n: 5 }), entry({ message: 'y' }), entry({ message: 'z' })];
        expect(removeSent(now, sent)).toEqual([entry({ n: 3 }), entry({ message: 'z' })]);
    });
    it('送っている間に種別が重くなったら、もう一度送る', () => {
        expect(removeSent([entry({ kind: KIND.CRASH })], [entry()])).toEqual([entry({ kind: KIND.CRASH })]);
    });
});

describe('currentScreen', () => {
    it('App.jsx と同じ決め方で画面を見分ける', () => {
        expect(currentScreen({ pathname: '/worker.html', search: '' })).toBe('worker');
        expect(currentScreen({ pathname: '/', search: '?mode=inventory' })).toBe('inventory');
        expect(currentScreen({ pathname: '/', search: '?tab=estimate' })).toBe('admin');
    });
});
