import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_SOURCE } from '../../utils/constants';

vi.mock('../../hooks/usePaidLeave', () => ({}));
vi.mock('../../hooks/useWorkerLeave', () => ({}));
vi.mock('../Toast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../ConfirmProvider', () => ({ useConfirm: () => ({ confirm: async () => true, prompt: async () => '' }) }));

const { ApprovalQueueItem, LeaveListItem } = await import('./MyLeave');
const { default: MyLeaveDialog } = await import('./MyLeaveDialog');

const names = new Map([[2, '鈴木 次郎']]);

describe('自分の休みの 1 件', () => {
    const render = (over) => renderToStaticMarkup(<LeaveListItem item={{
        key: 'row-1', date: '2026-12-20', title: '有給', kind: '有給', part: 'full', substituteForDate: null,
        status: PAID_LEAVE_REQUEST_STATUS.PENDING,
        request: { status: PAID_LEAVE_REQUEST_STATUS.PENDING, current_step: 1, steps: [{ step: 1, approver_worker_id: 2, decision: null }] },
        ...over,
    }} names={names} onOpen={() => {}} />);

    it('承認待ちの有給は状態と承認者を出し、取り下げ・取り消しのボタンは出さない', () => {
        const html = render({});
        expect(html).toContain('承認待ち');
        expect(html).toContain('鈴木 次郎の承認待ち');
        expect(html).toContain('開く');
        expect(html).not.toContain('取り下げ');
        expect(html).not.toContain('取り消す');
    });

    it('振休は「登録済み」と振替元を出す', () => {
        const html = render({ title: '振休(午前)', kind: '振休', part: 'am', substituteForDate: '2026-12-13', status: 'registered', request: null });
        expect(html).toContain('振休（午前）');
        expect(html).toContain('登録済み');
        expect(html).toContain('振替元 12/13(日)');
    });

    it('却下は理由を出す', () => {
        const html = render({
            status: PAID_LEAVE_REQUEST_STATUS.REJECTED,
            request: { status: PAID_LEAVE_REQUEST_STATUS.REJECTED, steps: [{ step: 1, decision: 'rejected', comment: '人手不足' }] },
        });
        expect(html).toContain('却下の理由：人手不足');
    });
});

describe('承認待ちの 1 件', () => {
    const item = (over) => ({
        request_id: 1, worker_name: '田中 太郎', leave_date: '2026-12-20', part: 'am', days: 0.5,
        source: PAID_LEAVE_REQUEST_SOURCE.DAILY_REPORT, step: 1, step_count: 2, proxy: false,
        insufficient_balance: false, available_days: 3, reason: null, created_at: '2026-12-10T01:00:00Z', ...over,
    });
    const render = (over) => renderToStaticMarkup(<ApprovalQueueItem item={item(over)} busy={false} onDecide={() => {}} />);

    it('段・理由・残日数の警告・代わりに決める印を出す', () => {
        const html = render({ reason: '通院' });
        expect(html).toContain('1/2 段目');
        expect(html).toContain('理由：通院');
        expect(html).not.toContain('残日数が足りません');
        expect(render({ available_days: 0 })).toContain('残日数が足りません');
        expect(render({ insufficient_balance: true })).toContain('残日数が足りません');
        expect(render({ proxy: true })).toContain('承認者なし（代わりに決める）');
    });

    it('入れた元の代わりに「事前／事後」と代理を出す', () => {
        expect(render({})).toContain('事前');
        expect(render({ created_at: '2026-12-20T03:00:00Z' })).toContain('事後（急な休み）');
        expect(render({ source: PAID_LEAVE_REQUEST_SOURCE.ADMIN, requested_by_name: '佐藤' })).toContain('事前・代理（佐藤 さんが入力）');
        expect(render({})).not.toContain('日報から');
    });
});

describe('「休み」画面のダイアログ', () => {
    it('代理入力中は代理先の作業員の名前と、代理入力中の帯を出す', () => {
        const html = renderToStaticMarkup(<MyLeaveDialog onClose={() => {}} proxy worker={{ id: 1, name: '田中 太郎' }} />);
        expect(html).toContain('田中 太郎 さんの休み');
        expect(html).toContain('代理入力中です');
    });

    it('代理入力でなければ「自分の休み」', () => {
        const html = renderToStaticMarkup(<MyLeaveDialog onClose={() => {}} worker={{ id: 1, name: '田中 太郎' }} />);
        expect(html).toContain('自分の休み');
        expect(html).not.toContain('代理入力中です');
    });
});
