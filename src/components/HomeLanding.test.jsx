import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../hooks/useSystemSettings', () => ({ useCompanyInfo: () => ({ companyInfo: { company_name: 'テスト塗装' } }) }));
vi.mock('./WeatherPanel', () => ({ default: () => null }));
vi.mock('../img/kimura-logo.svg', () => ({ default: 'logo.svg' }));

const { default: HomeLanding } = await import('./HomeLanding');

const item = (n, overrides = {}) => ({
    workerId: n, workerName: `作業員${n}`, certId: 100 + n, certName: `資格${n}`,
    expiryDate: '2027-01-10', daysLeft: 27, status: 'soon', ...overrides,
});

const render = (certAlert) => renderToStaticMarkup(
    <HomeLanding onNavigate={() => {}} onSignOut={() => {}} certAlert={certAlert} certAlertDays={60} />
);

describe('HomeLanding の資格期限の通知', () => {
    it('どの作業員のどの資格か、有効期限と残り日数を出す', () => {
        const html = render({
            expired: 1, soon: 1, total: 2,
            items: [
                item(1, { workerName: '山田 太郎', certName: '足場の組立て等作業主任者', expiryDate: '2026-12-01', daysLeft: -13, status: 'expired' }),
                item(2, { workerName: '鈴木 次郎', certName: '有機溶剤作業主任者', expiryDate: '2026-12-14', daysLeft: 0 }),
            ],
        });
        expect(html).toContain('期限切れ 1 件');
        expect(html).toContain('山田 太郎');
        expect(html).toContain('足場の組立て等作業主任者');
        expect(html).toContain('有効期限 2026/12/01');
        expect(html).toContain('13 日超過');
        expect(html).toContain('鈴木 次郎');
        expect(html).toContain('今日まで');
        expect(html).not.toContain('すべて表示');
    });

    it('6 件以上は 5 件だけ出して「すべて表示」を付ける', () => {
        const items = [1, 2, 3, 4, 5, 6, 7].map(n => item(n));
        const html = render({ expired: 0, soon: 7, total: 7, items });
        expect(html).toContain('作業員5');
        expect(html).not.toContain('作業員6');
        expect(html).toContain('すべて表示（ほか 2 件）');
    });

    it('id のない資格が同じ作業員に複数あっても両方出す', () => {
        const items = [
            item(1, { certId: undefined, certName: '資格A' }),
            item(1, { certId: undefined, certName: '資格B' }),
        ];
        const html = render({ expired: 0, soon: 2, total: 2, items });
        expect(html).toContain('資格A');
        expect(html).toContain('資格B');
    });

    it('対象がなければ通知を出さない', () => {
        expect(render({ expired: 0, soon: 0, total: 0, items: [] })).not.toContain('資格の期限を確認してください');
    });
});
