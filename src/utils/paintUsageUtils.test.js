import { describe, expect, it } from 'vitest';
import { buildUsageRates, changeUsageRate, emptyUsageRate, formatUsageRate, normalizeUsageUnit, sortUsageRates, toUsageRateForm } from './paintUsageUtils';

const form = (patch) => ({ ...emptyUsageRate(), ...patch });

describe('塗料の標準使用量', () => {
    it('範囲と 1 つの値を表示する', () => {
        expect(formatUsageRate({ rate_min: 0.12, rate_max: 0.15, unit: 'kg/㎡' })).toBe('0.12〜0.15 kg/㎡');
        expect(formatUsageRate({ rate_min: '0.120', rate_max: null, unit: 'kg/㎡' })).toBe('0.12 kg/㎡');
    });

    it('並び順の先頭を代表にし、元の配列は変えない', () => {
        const rates = [{ sort_order: 2 }, { sort_order: 1 }];
        expect(sortUsageRates(rates)[0].sort_order).toBe(1);
        expect(rates[0].sort_order).toBe(2);
        expect(sortUsageRates(undefined)).toEqual([]);
    });

    it('単位の書き方をそろえ、使えない単位は null にする', () => {
        expect(['kg/m2', 'kg/m²', 'ＫＧ／㎡', 'g / m2', 'ml/㎡', 'L/m2'].map(normalizeUsageUnit))
            .toEqual(['kg/㎡', 'kg/㎡', 'kg/㎡', 'g/㎡', 'mL/㎡', 'L/㎡']);
        expect([null, '', 'kg', 'm/缶'].map(normalizeUsageUnit)).toEqual([null, null, null, null]);
    });

    it('DB の行を入力欄に入れて、そのまま保存すると同じ値になる', () => {
        const row = {
            rate_min: 0.1, rate_max: 0.4, unit: 'kg/㎡', coats: '1回あたり', method: 'ローラー', condition: null,
            note: null, source_kind: '公式', source_name: 'カタログ', source_url: 'https://example.com/a.pdf', source_date: '2026-04',
        };
        expect(buildUsageRates([toUsageRateForm(row)])).toEqual({ rates: [row], error: null });
    });

    it('何も書いていない行は捨て、上限が下限と同じなら 1 つの値にする', () => {
        const { rates } = buildUsageRates([form({}), form({ rate_min: '0.2', rate_max: '0.2' })]);
        expect(rates).toHaveLength(1);
        expect(rates[0]).toMatchObject({ rate_min: 0.2, rate_max: null, coats: null });
    });

    it('保存できない入力は、何件目かを知らせる', () => {
        expect(buildUsageRates([form({ rate_min: '0.1' }), form({ rate_max: '0.2' })]).error).toMatch(/2件目.*使用量を入れて/);
        expect(buildUsageRates([form({ rate_min: '0' })]).error).toMatch(/1件目/);
        expect(buildUsageRates([form({ condition: '外壁' })]).error).toMatch(/使用量を入れて/);
        expect(buildUsageRates([form({ rate_min: '0.3', rate_max: '0.2' })]).error).toMatch(/下限以上/);
        expect(buildUsageRates([form({ rate_min: '0.3', source_url: 'javascript:alert(1)' })]).error).toMatch(/URL/);
    });

    it('値を書き換えたときだけ、出典の区分を「社内」にする', () => {
        const rate = form({ rate_min: '0.1', source_kind: '公式' });
        expect(changeUsageRate(rate, { rate_min: '0.2' }).source_kind).toBe('社内');
        expect(changeUsageRate(rate, { condition: '外壁' }).source_kind).toBe('公式');
        expect(changeUsageRate(rate, { source_kind: '二次' }).source_kind).toBe('二次');
        expect(changeUsageRate(form({}), { rate_min: '0.2' }).source_kind).toBe('');
    });
});
