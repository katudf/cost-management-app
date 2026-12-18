import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../hooks/usePaidLeave', () => ({ useLeaveFeed: () => ({ items: [], seenAt: null }), deletePaidLeaveEvents: vi.fn() }));
vi.mock('../Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../ConfirmProvider', () => ({ useConfirm: () => ({ confirm: vi.fn() }) }));

const { LeaveFeedSection } = await import('./LeaveFeedPanel');

const item = (n, kind = 'requested') => ({
    key: `k${n}`, kind, occurredAt: `2026-12-18T0${n}:00:00Z`, workerName: `社員 ${n}`,
    from: '2026-12-24', to: '2026-12-24', part: 'full', deciderName: null,
});

const html = (items, seenAt = null) => renderToStaticMarkup(<LeaveFeedSection items={items} seenAt={seenAt} onOpen={() => {}} />);

describe('お知らせの欄（§15）', () => {
    it('出来事が無ければ何も出さない', () => {
        expect(html([])).toBe('');
    });

    it('初めは 5 件と「もっと見る」。前回より後に「新」、許可には決めた人', () => {
        const out = html([item(7, 'approved'), item(6), item(5), item(4), item(3), item(2)], '2026-12-18T05:30:00Z');
        expect(out.match(/<li/g)).toHaveLength(5);
        expect(out.match(/>新</g)).toHaveLength(2);
        expect(out).toContain('社員 7の12月24日の有給申請は許可されました');
        expect(out).toContain('（事務所）');
        expect(out).toContain('12/18 16:00');
        expect(out).toContain('もっと見る（ほか 1 件）');
        expect(out).not.toContain('社員 2が');
    });

    it('消せる人（システム管理者）にだけ選ぶ欄を出す。選ぶまで消すボタンは出さない', () => {
        expect(html([item(3)])).not.toContain('type="checkbox"');
        const out = renderToStaticMarkup(<LeaveFeedSection items={[item(3), item(2)]} seenAt={null} onOpen={() => {}} canDelete onDelete={async () => true} />);
        expect(out.match(/type="checkbox"/g)).toHaveLength(2);
        expect(out).not.toContain('選んだお知らせを消す');
    });

    it('5 件以下なら「もっと見る」を出さない。初めての端末では「新」を付けない', () => {
        const out = html([item(3), item(2)]);
        expect(out).not.toContain('もっと見る');
        expect(out).not.toContain('>新<');
    });
});
