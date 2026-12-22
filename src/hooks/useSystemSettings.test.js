import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ calls: [], states: [], index: 0, updated: [{ id: 1 }], row: { hourly_wage: 4000 } }));

vi.mock('react', () => ({
    useState: (initial) => {
        const i = h.index++;
        if (h.states.length <= i) h.states.push(initial);
        return [h.states[i], (v) => { h.states[i] = v; }];
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
}));
vi.mock('../lib/supabase', () => ({
    supabase: {
        from: (table) => {
            const q = {
                select: () => q, eq: () => q,
                maybeSingle: async () => ({ data: h.row, error: null }),
                update: (patch) => { h.calls.push([table, patch]); return q; },
                then: (ok, ng) => Promise.resolve({ data: h.updated, error: null }).then(ok, ng),
            };
            return q;
        },
    },
}));

import { useSystemSettings, fetchHourlyWage } from './useSystemSettings';

const onSaved = vi.fn();
const render = () => { h.index = 0; return useSystemSettings({ hourlyWage: 4000, onHourlyWageSaved: onSaved }); };

describe('人工単価（cost_settings）', () => {
    beforeEach(() => { h.calls = []; h.states = []; h.updated = [{ id: 1 }]; h.row = { hourly_wage: 4000 }; onSaved.mockClear(); });

    it('行が読めないときは null を返す', async () => {
        expect(await fetchHourlyWage()).toBe(4000);
        h.row = null;
        expect(await fetchHourlyWage()).toBeNull();
    });

    it('変えた項目だけを、それぞれの表に保存する', async () => {
        render().setLocalWage(4200);
        await render().save();
        expect(h.calls).toEqual([['cost_settings', expect.objectContaining({ hourly_wage: 4200 })]]);
        expect(onSaved).toHaveBeenCalledWith(4200);
    });

    it('見積の有効期限だけの変更では人工単価に触れない', async () => {
        render().setValidDays(60);
        await render().save();
        expect(h.calls).toEqual([['system_settings', expect.objectContaining({ est_default_valid_days: 60 })]]);
        expect(h.calls[0][1]).not.toHaveProperty('hourly_wage');
        expect(onSaved).not.toHaveBeenCalled();
    });

    it('権限が無く 1 行も変わらなければ、保存できたことにしない', async () => {
        h.updated = [];
        render().setLocalWage(4200);
        await expect(render().save()).rejects.toThrow('管理者だけ');
        expect(onSaved).not.toHaveBeenCalled();
    });
});
