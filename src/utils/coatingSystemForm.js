import { PAINT_USAGE_UNIT_LIST } from './constants';

/**
 * 塗装仕様（coating_systems / coating_system_steps）の編集画面の値と、保存する値の変換。
 *
 * 保存は全項目の上書き・構成行の入れ直しなので、画面に入力欄のない項目（代表製品 primary_product_id）も
 * 持ち回らないと、編集しただけで消える。使用量は、空なら製品の標準使用量を使う（見積の材料原価。docs/specs/estimate-material-cost.md）。
 */

/** 工程を足したときの値 */
export const emptyCoatingStep = () => ({
    process_role_id: '', product_id: '', coat_count: '1', usage_rate: '', usage_unit: PAINT_USAGE_UNIT_LIST[0], usage_basis: '',
});

/** DB の塗装仕様 → 編集画面の値 */
export const toCoatingSystemForm = (system) => ({
    form: {
        id: system.id,
        name: system.name ?? '',
        target_use: system.target_use ?? '',
        description: system.description ?? '',
        primary_product_id: system.primary_product_id ?? null,
    },
    steps: (system.steps || []).map((step) => ({
        process_role_id: String(step.process_role_id),
        product_id: String(step.product_id),
        coat_count: String(step.coat_count ?? 1),
        usage_rate: step.usage_rate == null ? '' : String(Number(step.usage_rate)),
        usage_unit: step.usage_unit ?? PAINT_USAGE_UNIT_LIST[0],
        usage_basis: step.usage_basis ?? '',
    })),
});

/** 編集画面の値 → 保存する値 */
export const buildCoatingSystemSave = (form, steps) => ({
    system: {
        name: form.name.trim(),
        target_use: form.target_use.trim() || null,
        description: form.description.trim() || null,
        primary_product_id: form.primary_product_id,
    },
    steps: steps.map((step) => ({
        process_role_id: Number(step.process_role_id),
        product_id: Number(step.product_id),
        coat_count: Number(step.coat_count),
        usage_rate: step.usage_rate === '' ? null : Number(step.usage_rate),
        usage_unit: step.usage_rate === '' ? null : step.usage_unit,
        usage_basis: step.usage_rate === '' ? null : step.usage_basis,
    })),
});

/** 保存できない工程の入力があれば、その説明を返す */
export const coatingStepError = (steps) => {
    if (steps.some((s) => !s.process_role_id || !s.product_id)) return 'すべての構成行で工程区分と製品を選択してください';
    if (steps.some((s) => !(Number.isInteger(Number(s.coat_count)) && Number(s.coat_count) >= 1))) return '塗り回数は1以上の整数で入れてください';
    if (steps.some((s) => s.usage_rate !== '' && !(Number(s.usage_rate) > 0))) return '使用量は0より大きい数で入れてください';
    if (steps.some((s) => s.usage_rate !== '' && !s.usage_basis)) return '使用量を入れた行は、1回あたりか合計かを選んでください';
    return null;
};
