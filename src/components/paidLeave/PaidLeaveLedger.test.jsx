import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../hooks/usePaidLeave', () => ({ fetchPaidLeaveRequests: () => new Promise(() => {}) }));
vi.mock('../Toast', () => ({ useToast: () => ({ showToast: () => {} }) }));

const { default: PaidLeaveLedger } = await import('./PaidLeaveLedger');

const grant = (over) => ({ id: 1, worker_id: 1, grant_date: '2026-04-01', expires_on: '2028-03-31', days: 12, source: 'auto', status: 'confirmed', ...over });
const render = (props) => renderToStaticMarkup(
    <PaidLeaveLedger employees={[]} grants={[]} adjustments={[]} balances={[]} today="2026-12-16" {...props} />
);

describe('管理簿の画面', () => {
    it('付与の記録がある社員がいなければ、そう出す', () => {
        expect(render({ employees: [{ id: 1, name: '田中' }] })).toContain('付与の記録がある社員がいません');
    });

    it('確定した付与がある社員だけを選べ、退職した人には印を付ける。年は基準日から', () => {
        const html = render({
            employees: [
                { id: 1, name: '田中', resignation_date: null },
                { id: 2, name: '鈴木', resignation_date: '2026-01-31' },
                { id: 3, name: '佐藤', resignation_date: null },
            ],
            grants: [grant(), grant({ id: 2, worker_id: 2, grant_date: '2025-10-01' }), grant({ id: 3, worker_id: 3, status: 'excluded' })],
        });
        expect(html).toContain('>田中</option>');
        expect(html).toContain('>鈴木（退職）</option>');
        expect(html).not.toContain('佐藤');
        expect(html).toContain('value="2026">2026 年</option>');
        expect(html).toContain('value="2025">2025 年</option>');
        expect(html).toContain('Excel（全員分・1 人 1 シート）');
        // 取得日を読み込むまでは表を出さない
        expect(html).toContain('読み込み中');
    });
});
