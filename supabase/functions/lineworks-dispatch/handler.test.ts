import { describe, it, expect } from 'vitest';
import {
    certExpiryUrl, composeChunks, composeMessages, dispatchOutbox, isValidDispatchToken, MAX_CLAIM_ROUNDS, MAX_TEXT_LENGTH,
    paidLeaveUrl, urlForRow, type DispatchStore, type OutboxRow,
} from './handler.ts';

const row = (id: number, recipient_type: 'worker' | 'staff', recipient_id: number, message: string): OutboxRow =>
    ({ id, kind: 'overtime_pending', recipient_type, recipient_id, message, attempts: 1 });

function fakeStore({
    rows = [] as OutboxRow[],
    enabled = true,
    workers = new Map<number, string>(),
    staff = new Map<number, string>(),
    adminAppUrl = ' ',
} = {}) {
    const marks: { ids: number[]; status: string; error?: string }[] = [];
    const store: DispatchStore = {
        claim: async () => rows,
        loadSettings: async () => ({ enabled, workerAppUrl: 'https://app.example/worker.html', adminAppUrl }),
        resolveRecipients: async () => ({ workers, staff }),
        mark: async (ids, status, error) => { marks.push({ ids, status, error }); },
    };
    return { store, marks };
}

function fakeSender(failFor: string[] = []) {
    const sent: { userId: string; text: string }[] = [];
    const send = async (userId: string, text: string) => {
        if (failFor.includes(userId)) throw new Error(`送信失敗 (400): ${userId}`);
        sent.push({ userId, text });
    };
    return { sent, getSender: async () => send };
}

describe('composeMessages', () => {
    it('1 人宛ての本文を 1 通にまとめ、最後に URL を付ける', () => {
        expect(composeMessages(['A', 'B'], 'https://x')).toEqual(['A\n\nB\n\nhttps://x']);
    });

    it('URL が無ければ付けない', () => {
        expect(composeMessages(['A'], null)).toEqual(['A']);
    });

    it('1000 文字を超えるときは分ける。どの通も上限以内', () => {
        const long = 'あ'.repeat(600);
        const out = composeMessages([long, long, 'C'], 'https://x');
        expect(out).toHaveLength(2);
        expect(out.every(t => t.length <= MAX_TEXT_LENGTH)).toBe(true);
        expect(out[1]).toBe(`${long}\n\nC\n\nhttps://x`);
    });

    it('1 件で上限を超える本文は切り詰める', () => {
        const [only] = composeMessages(['い'.repeat(1200)], 'https://x');
        expect(only.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
        expect(only.endsWith('…\n\nhttps://x')).toBe(true);
    });
});

describe('dispatchOutbox', () => {
    it('取り出した件数が limit と同じなら続けて取り出す（上限 MAX_CLAIM_ROUNDS 回）', async () => {
        const batches = [[row(1, 'worker', 10, 'A'), row(2, 'worker', 10, 'B')], [row(3, 'worker', 10, 'C')]];
        const { store } = fakeStore({ workers: new Map([[10, 'tanaka@example.com']]) });
        let calls = 0;
        store.claim = async () => batches[calls++] ?? [];
        let senderCalls = 0;
        const { sent, getSender } = fakeSender();
        const counted = async () => { senderCalls++; return getSender(); };
        expect(await dispatchOutbox(store, counted, 2)).toMatchObject({ claimed: 3, sent: 3 });
        expect(calls).toBe(2);
        expect(senderCalls).toBe(1);
        expect(sent).toHaveLength(2);

        const full = fakeStore({ rows: [row(9, 'worker', 10, 'X')], workers: new Map([[10, 'tanaka@example.com']]) });
        let fullCalls = 0;
        const claimFull = full.store.claim;
        full.store.claim = async (n) => { fullCalls++; return claimFull(n); };
        await dispatchOutbox(full.store, fakeSender().getSender, 1);
        expect(fullCalls).toBe(MAX_CLAIM_ROUNDS);
    });

    it('送る行が無ければ設定も読まずに終わる', async () => {
        const { store, marks } = fakeStore();
        const { getSender } = fakeSender();
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ claimed: 0, sent: 0 });
        expect(marks).toEqual([]);
    });

    it('宛先ごとに 1 通にまとめて送り、行を送信済みにする。作業員には作業員画面、担当者は URL 空なので付けない', async () => {
        const { store, marks } = fakeStore({
            rows: [row(1, 'worker', 10, '残業A'), row(2, 'staff', 20, '見積'), row(3, 'worker', 10, '残業B')],
            workers: new Map([[10, 'tanaka@example.com']]),
            staff: new Map([[20, 'office@example.com']]),
        });
        const { sent, getSender } = fakeSender();
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ claimed: 3, sent: 3, failed: 0 });
        expect(sent).toEqual([
            { userId: 'tanaka@example.com', text: '残業A\n\n残業B\n\nhttps://app.example/worker.html' },
            { userId: 'office@example.com', text: '見積' },
        ]);
        expect(marks).toEqual([
            { ids: [1, 3], status: 'sent', error: undefined },
            { ids: [2], status: 'sent', error: undefined },
        ]);
    });

    it('LINE WORKS ID が無い宛先は送らずに「宛先なし」にする', async () => {
        const { store, marks } = fakeStore({ rows: [row(1, 'worker', 10, 'A')] });
        const { sent, getSender } = fakeSender();
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ noRecipient: 1, sent: 0 });
        expect(sent).toEqual([]);
        expect(marks).toEqual([{ ids: [1], status: 'no_recipient', error: undefined }]);
    });

    it('通知が無効なら送らずに disabled にする', async () => {
        const { store, marks } = fakeStore({ rows: [row(1, 'worker', 10, 'A')], enabled: false, workers: new Map([[10, 'x']]) });
        const { sent, getSender } = fakeSender();
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ disabled: 1 });
        expect(sent).toEqual([]);
        expect(marks).toEqual([{ ids: [1], status: 'disabled', error: undefined }]);
    });

    it('1 人分の送信に失敗しても、ほかの人には送る。失敗した行はエラーを残す', async () => {
        const { store, marks } = fakeStore({
            rows: [row(1, 'worker', 10, 'A'), row(2, 'worker', 11, 'B')],
            workers: new Map([[10, 'bad'], [11, 'good']]),
        });
        const { sent, getSender } = fakeSender(['bad']);
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ sent: 1, failed: 1 });
        expect(sent.map(s => s.userId)).toEqual(['good']);
        expect(marks).toContainEqual({ ids: [1], status: 'failed', error: '送信失敗 (400): bad' });
    });

    it('分けた 2 通目で失敗したら、届いた 1 通目の行は送信済み、残りだけ失敗にする（送り直しで重複させない）', async () => {
        const long = 'あ'.repeat(600);
        const { store, marks } = fakeStore({
            rows: [row(1, 'worker', 10, long), row(2, 'worker', 10, long)],
            workers: new Map([[10, 'x']]),
        });
        let calls = 0;
        const getSender = async () => async () => { calls += 1; if (calls === 2) throw new Error('送信失敗 (500)'); };
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ sent: 1, failed: 1 });
        expect(marks).toEqual([
            { ids: [1], status: 'sent', error: undefined },
            { ids: [2], status: 'failed', error: '送信失敗 (500)' },
        ]);
    });

    it('結果の書き戻しに失敗しても、ほかの宛先への送信は続ける', async () => {
        const { store } = fakeStore({
            rows: [row(1, 'worker', 10, 'A'), row(2, 'worker', 11, 'B')],
            workers: new Map([[10, 'a'], [11, 'b']]),
        });
        store.mark = async (ids) => { if (ids.includes(1)) throw new Error('db down'); };
        const { sent, getSender } = fakeSender();
        await expect(dispatchOutbox(store, getSender)).resolves.toMatchObject({ sent: 2 });
        expect(sent.map(s => s.userId)).toEqual(['a', 'b']);
    });

    it('認証情報が無いなど送る前に失敗したら、送る予定の行をすべて失敗にする', async () => {
        const { store, marks } = fakeStore({
            rows: [row(1, 'worker', 10, 'A'), row(2, 'worker', 99, 'B')],
            workers: new Map([[10, 'x']]),
        });
        const getSender = async () => { throw new Error('LINE WORKS の設定が不足しています'); };
        expect(await dispatchOutbox(store, getSender)).toMatchObject({ failed: 1, noRecipient: 1 });
        expect(marks).toEqual([
            { ids: [2], status: 'no_recipient', error: undefined },
            { ids: [1], status: 'failed', error: 'LINE WORKS の設定が不足しています' },
        ]);
    });
});

describe('composeChunks', () => {
    it('1 通ごとに、入れた行の id を返す', () => {
        const long = 'あ'.repeat(600);
        expect(composeChunks([{ id: 7, message: long }, { id: 8, message: 'B' }, { id: 9, message: long }], null)
            .map(c => c.ids)).toEqual([[7, 8], [9]]);
    });
});

describe('isValidDispatchToken', () => {
    it('同じ値だけを通す', () => {
        expect(isValidDispatchToken('abc123', 'abc123')).toBe(true);
        expect(isValidDispatchToken('abc124', 'abc123')).toBe(false);
        expect(isValidDispatchToken('abc', 'abc123')).toBe(false);
        expect(isValidDispatchToken(null, 'abc123')).toBe(false);
        expect(isValidDispatchToken('', '')).toBe(false);
        expect(isValidDispatchToken('abc123', undefined)).toBe(false);
    });
});

describe('資格の期限の通知（cert_expiry）の URL', () => {
    const settings = { enabled: true, workerAppUrl: 'https://app.example/worker.html', adminAppUrl: 'https://app.example/?tab=estimate' };

    it('管理者画面の URL の tab を settings に替え、sub=certs を足す', () => {
        expect(certExpiryUrl('https://app.example/?tab=estimate')).toBe('https://app.example/?tab=settings&sub=certs');
        expect(certExpiryUrl(' https://app.example/ ')).toBe('https://app.example/?tab=settings&sub=certs');
    });

    it('空なら付けない。URL として読めなければそのまま使う', () => {
        expect(certExpiryUrl(null)).toBeNull();
        expect(certExpiryUrl('  ')).toBeNull();
        expect(certExpiryUrl('app.example/?tab=estimate')).toBe('app.example/?tab=estimate');
    });

    it('種類と宛先で URL を選ぶ', () => {
        expect(urlForRow({ kind: 'cert_expiry', recipient_type: 'staff' }, settings)).toBe('https://app.example/?tab=settings&sub=certs');
        expect(urlForRow({ kind: 'estimate_pending', recipient_type: 'staff' }, settings)).toBe('https://app.example/?tab=estimate');
        expect(urlForRow({ kind: 'overtime_pending', recipient_type: 'worker' }, settings)).toBe('https://app.example/worker.html');
        expect(urlForRow({ kind: 'paid_leave_pending', recipient_type: 'staff' }, settings)).toBe('https://app.example/?tab=workers&sub=paid_leave');
        expect(urlForRow({ kind: 'paid_leave_approved', recipient_type: 'worker' }, settings)).toBe('https://app.example/worker.html');
        expect(paidLeaveUrl(null)).toBeNull();
    });

    it('同じ担当者への見積と資格の期限の通知は、別の通にしてそれぞれの URL を付ける', async () => {
        const rows: OutboxRow[] = [
            { id: 1, kind: 'estimate_pending', recipient_type: 'staff', recipient_id: 7, message: '見積', attempts: 1 },
            { id: 2, kind: 'cert_expiry', recipient_type: 'staff', recipient_id: 7, message: '資格', attempts: 1 },
            { id: 3, kind: 'estimate_returned', recipient_type: 'staff', recipient_id: 7, message: '差し戻し', attempts: 1 },
        ];
        const { store, marks } = fakeStore({
            rows, staff: new Map([[7, 'staff7']]), adminAppUrl: 'https://app.example/?tab=estimate',
        });
        const { sent, getSender } = fakeSender();
        const result = await dispatchOutbox(store, getSender);
        expect(result.sent).toBe(3);
        expect(sent).toEqual([
            { userId: 'staff7', text: '見積\n\n差し戻し\n\nhttps://app.example/?tab=estimate' },
            { userId: 'staff7', text: '資格\n\nhttps://app.example/?tab=settings&sub=certs' },
        ]);
        expect(marks.filter(m => m.status === 'sent').flatMap(m => m.ids).sort()).toEqual([1, 2, 3]);
    });
});
