import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_SOURCE } from '../../utils/constants';

vi.mock('../../hooks/usePaidLeave', () => ({}));
vi.mock('../../hooks/useWorkerLeave', () => ({}));
vi.mock('../../hooks/useCompanyHolidays', () => ({}));
vi.mock('../Toast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../ConfirmProvider', () => ({ useConfirm: () => ({ confirm: async () => true, prompt: async () => '' }) }));

const { ApprovalQueueItem, ApprovalGroupItem, LeaveListItem, LeaveGroupItem } = await import('./MyLeave');
const { groupDecisionMessage } = await import('./leaveGroupDecision');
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

describe('期間でまとめて入れた有給（§12）', () => {
    const queueItem = (id, date, over) => ({
        request_id: id, worker_name: '田中 太郎', leave_date: date, part: 'full', days: 1, group_id: 'g1',
        source: PAID_LEAVE_REQUEST_SOURCE.DAILY_REPORT, step: 1, step_count: 2, proxy: false,
        insufficient_balance: false, available_days: 5, reason: '帰省', created_at: '2026-12-10T01:00:00Z', ...over,
    });

    it('承認待ちは 1 行で期間・日数・理由を出し、まとめて決めるボタンと日ごとの行を出す', () => {
        const items = [queueItem(1, '2026-12-24'), queueItem(2, '2026-12-25'), queueItem(3, '2026-12-28')];
        const html = renderToStaticMarkup(<ApprovalGroupItem items={items} busy={false} onDecide={() => {}} onDecideGroup={() => {}} defaultOpen />);
        expect(html).toContain('12/24(木)〜12/28(月)');
        expect(html).toContain('有給 3 日');
        expect(html).toContain('理由：帰省');
        expect(html).toContain('まとめて承認');
        expect(html).toContain('まとめて却下');
        expect(html).toContain('使える残り 7 日');
        expect(html).not.toContain('残日数が足りません');
        // 日ごとに開くと 1 日ずつの承認・却下も出る
        expect(html.split('1/2 段目').length - 1).toBe(4);
        const short = renderToStaticMarkup(<ApprovalGroupItem items={[queueItem(1, '2026-12-24', { available_days: 0 }), queueItem(2, '2026-12-25', { available_days: 0 })]}
            busy={false} onDecide={() => {}} onDecideGroup={() => {}} />);
        expect(short).toContain('残日数が足りません');
    });

    it('自分の休みは 1 行で状態ごとの日数を出し、取りやめられる日があるときだけ「まとめて取りやめる」', () => {
        const item = (date, status) => ({
            key: `row-${date}`, date, title: '有給', kind: '有給', part: 'full', substituteForDate: null, status,
            request: { status, days: 1, group_id: 'g1', reason: '帰省', steps: [] },
        });
        const render = (items, unrestricted = false) => renderToStaticMarkup(<LeaveGroupItem items={items} names={names} onOpen={() => {}}
            today="2026-12-17" unrestricted={unrestricted} busy={false} onCancel={() => {}} />);
        const html = render([item('2026-12-24', 'approved'), item('2026-12-23', 'pending'), item('2026-12-22', 'pending')]);
        expect(html).toContain('12/22(火)〜12/24(木)');
        expect(html).toContain('承認待ち 2・承認済み 1');
        expect(html).toContain('まとめて取りやめる');
        expect(html).toContain('日ごとに見る');
        const locked = [item('2026-12-16', 'approved'), item('2026-12-17', 'approved')];
        expect(render(locked)).not.toContain('まとめて取りやめる');
        expect(render(locked, true)).toContain('まとめて取りやめる');
    });

    it('まとめて決めた結果の知らせ', () => {
        expect(groupDecisionMessage({ approved: 0, pending: 3, rejected: 0 })).toBe('3 日を承認しました（次の段の承認待ちになりました）');
        expect(groupDecisionMessage({ approved: 3, pending: 0, rejected: 0 })).toBe('3 日を承認しました');
        expect(groupDecisionMessage({ approved: 0, pending: 0, rejected: 2 })).toBe('2 日を却下しました');
    });
});
