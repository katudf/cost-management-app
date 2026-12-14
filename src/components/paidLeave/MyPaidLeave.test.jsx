import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_SOURCE } from '../../utils/constants';

vi.mock('../../hooks/usePaidLeave', () => ({}));
vi.mock('../Toast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../ConfirmProvider', () => ({ useConfirm: () => ({ confirm: async () => true, prompt: async () => '' }) }));

const { ApprovalQueueItem, MyRequestItem } = await import('./MyPaidLeave');

const TODAY = '2026-12-15';
const names = new Map([[2, '鈴木 次郎']]);
const request = (over) => ({
    id: 1, worker_id: 1, leave_date: '2026-12-20', part: 'full', days: 1, source: PAID_LEAVE_REQUEST_SOURCE.ADVANCE,
    status: PAID_LEAVE_REQUEST_STATUS.PENDING, current_step: 1, cancel_reason: null,
    steps: [{ step: 1, approver_worker_id: 2, decision: null, comment: null }], ...over,
});
const renderRequest = (over) => renderToStaticMarkup(
    <MyRequestItem request={request(over)} names={names} today={TODAY} busy={false} onWithdraw={() => {}} onCancel={() => {}} />
);

describe('自分の申請の 1 件', () => {
    it('承認待ちは取り下げだけを出し、承認者を出す', () => {
        const html = renderRequest({});
        expect(html).toContain('取り下げ');
        expect(html).not.toContain('取り消す');
        expect(html).toContain('鈴木 次郎の承認待ち');
    });

    it('承認済みで取得日が今日より後なら取り消せる。今日以前は取り消せない', () => {
        const future = renderRequest({ status: PAID_LEAVE_REQUEST_STATUS.APPROVED, current_step: null });
        expect(future).toContain('取り消す');
        expect(future).not.toContain('取り下げ</button>');
        const past = renderRequest({ status: PAID_LEAVE_REQUEST_STATUS.APPROVED, current_step: null, leave_date: TODAY });
        expect(past).not.toContain('取り消す');
    });

    it('却下の理由と、取り下げ・取り消しの理由を出し分ける', () => {
        const rejected = renderRequest({
            status: PAID_LEAVE_REQUEST_STATUS.REJECTED, current_step: null,
            steps: [{ step: 1, approver_worker_id: 2, decision: 'rejected', comment: '人手不足' }],
        });
        expect(rejected).toContain('却下の理由：人手不足');
        expect(renderRequest({ status: PAID_LEAVE_REQUEST_STATUS.WITHDRAWN, current_step: null, cancel_reason: '置き換え' }))
            .toContain('取り下げの理由：置き換え');
        expect(renderRequest({ status: PAID_LEAVE_REQUEST_STATUS.CANCELLED, current_step: null, cancel_reason: '予定変更' }))
            .toContain('取り消しの理由：予定変更');
    });
});

describe('承認待ちの 1 件', () => {
    const item = (over) => ({
        request_id: 1, worker_name: '田中 太郎', leave_date: '2026-12-20', part: 'am', days: 0.5,
        source: PAID_LEAVE_REQUEST_SOURCE.DAILY_REPORT, step: 1, step_count: 2, proxy: false,
        insufficient_balance: false, available_days: 3, reason: null, ...over,
    });
    const render = (over) => renderToStaticMarkup(<ApprovalQueueItem item={item(over)} busy={false} onDecide={() => {}} />);

    it('段・時間帯・残りを出し、足りていれば警告しない', () => {
        const html = render({});
        expect(html).toContain('1/2 段目');
        expect(html).toContain('2026-12-20（午前）');
        expect(html).toContain('使える残り 3 日');
        expect(html).not.toContain('残日数が足りません');
        expect(html).not.toContain('代わりに決める');
    });

    it('残りが足りない・申請時に足りなかったときは警告し、承認者なしは代わりに決める印を出す', () => {
        expect(render({ available_days: 0 })).toContain('残日数が足りません');
        expect(render({ insufficient_balance: true })).toContain('残日数が足りません');
        expect(render({ proxy: true })).toContain('承認者なし（代わりに決める）');
    });
});
