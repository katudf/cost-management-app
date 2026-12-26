import { describe, it, expect } from 'vitest';
import { buildCoatingSystemSave, coatingStepError, emptyCoatingStep, toCoatingSystemForm } from './coatingSystemForm';

const SYSTEM = {
    id: 5, name: '住宅屋根シリコン系', target_use: '住宅屋根', description: null, primary_product_id: 12,
    steps: [
        { id: 1, step_order: 1, process_role_id: 3, product_id: 11, coat_count: 1 },
        { id: 2, step_order: 2, process_role_id: 5, product_id: 12, coat_count: 2, usage_rate: 0.3, usage_unit: 'kg/㎡', usage_basis: '合計' },
    ],
};

describe('塗装仕様の編集', () => {
    it('開いてそのまま保存しても、塗り回数・使用量・代表製品が残る', () => {
        const { form, steps } = toCoatingSystemForm(SYSTEM);
        expect(buildCoatingSystemSave(form, steps)).toEqual({
            system: { name: '住宅屋根シリコン系', target_use: '住宅屋根', description: null, primary_product_id: 12 },
            steps: [
                { process_role_id: 3, product_id: 11, coat_count: 1, usage_rate: null, usage_unit: null, usage_basis: null },
                { process_role_id: 5, product_id: 12, coat_count: 2, usage_rate: 0.3, usage_unit: 'kg/㎡', usage_basis: '合計' },
            ],
        });
    });

    it('代表製品がない仕様は null のまま保存する', () => {
        const { form, steps } = toCoatingSystemForm({ ...SYSTEM, primary_product_id: null });
        expect(buildCoatingSystemSave(form, steps).system.primary_product_id).toBeNull();
    });

    it('足りない・使えない入力は、保存の前に知らせる', () => {
        const good = { ...emptyCoatingStep(), process_role_id: '3', product_id: '11' };
        expect(coatingStepError([good])).toBeNull();
        expect(coatingStepError([emptyCoatingStep()])).toContain('製品を選択');
        expect(coatingStepError([{ ...good, coat_count: '' }])).toContain('塗り回数');
        expect(coatingStepError([{ ...good, coat_count: '1.5' }])).toContain('塗り回数');
        expect(coatingStepError([{ ...good, usage_rate: '0', usage_basis: '合計' }])).toContain('使用量は0より');
        expect(coatingStepError([{ ...good, usage_rate: '0.2' }])).toContain('1回あたりか合計');
    });
});
