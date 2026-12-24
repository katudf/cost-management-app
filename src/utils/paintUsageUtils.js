/**
 * 塗料製品の標準使用量（paint_product_usage_rates）の表示と入力の関数（docs/specs/paint-usage-rates.md）。
 * 1 製品に条件ごとの行を何件でも持ち、先頭の行を「代表」として一覧に出す。
 */
import { PAINT_USAGE_SOURCE_KIND, PAINT_USAGE_UNIT_LIST } from './constants';

/** 並び順にそろえた行（先頭が代表） */
export const sortUsageRates = (rates) => [...(rates || [])].sort((a, b) => a.sort_order - b.sort_order);

/** 「0.12〜0.15 kg/㎡」。1 つの値だけなら「0.12 kg/㎡」 */
export const formatUsageRate = ({ rate_min: min, rate_max: max, unit }) =>
    `${Number(min)}${max == null ? '' : `〜${Number(max)}`} ${unit}`;

/** 単位の書き方をそろえる（kg/m2・ｋｇ／m² → kg/㎡）。使えない単位は null */
export const normalizeUsageUnit = (text) => {
    // NFKC で ㎡ と m² は m2 になる
    const key = (text || '').normalize('NFKC').replace(/\s/g, '').toLowerCase();
    return PAINT_USAGE_UNIT_LIST.find((unit) => unit.normalize('NFKC').toLowerCase() === key) ?? null;
};

const TEXT_FIELDS = ['coats', 'method', 'condition', 'note', 'source_kind', 'source_name', 'source_url', 'source_date'];

export const emptyUsageRate = () => ({
    rate_min: '', rate_max: '', unit: PAINT_USAGE_UNIT_LIST[0], ...Object.fromEntries(TEXT_FIELDS.map((key) => [key, ''])),
});

/** DB の行 → 入力欄の値 */
export const toUsageRateForm = (rate) => ({
    rate_min: String(Number(rate.rate_min)),
    rate_max: rate.rate_max == null ? '' : String(Number(rate.rate_max)),
    unit: rate.unit,
    ...Object.fromEntries(TEXT_FIELDS.map((key) => [key, rate[key] ?? ''])),
});

/** 値を書き換えたら、資料の値ではなくなるので出典の区分を「社内」にする（あとから選び直せる） */
export const changeUsageRate = (rate, patch) => {
    const isValueChanged = ['rate_min', 'rate_max', 'unit'].some((key) => key in patch && patch[key] !== rate[key]);
    return { ...rate, ...(isValueChanged && rate.source_kind ? { source_kind: PAINT_USAGE_SOURCE_KIND.IN_HOUSE } : {}), ...patch };
};

const isBlank = (rate) => rate.rate_min === '' && rate.rate_max === '' && TEXT_FIELDS.every((key) => !rate[key].trim());

/**
 * 入力欄の値 → 保存する行。何も書いていない行は捨てる
 * @returns {{ rates: object[], error: string|null }}
 */
export const buildUsageRates = (forms) => {
    const rates = [];
    for (const [index, form] of forms.entries()) {
        if (isBlank(form)) continue;
        const fail = (message) => ({ rates: [], error: `標準使用量の${index + 1}件目: ${message}` });
        const min = Number(form.rate_min);
        const max = form.rate_max === '' ? null : Number(form.rate_max);
        if (!(min > 0)) return fail('使用量を入れてください（上限だけの入力はできません）');
        if (max !== null && !(max >= min)) return fail('上限は、下限以上の値にしてください');
        const url = form.source_url.trim();
        if (url && !/^https?:\/\//.test(url)) return fail('出典のURLは http から始まるものを入れてください');
        rates.push({
            rate_min: min,
            rate_max: max === min ? null : max,
            unit: form.unit,
            ...Object.fromEntries(TEXT_FIELDS.map((key) => [key, form[key].trim() || null])),
        });
    }
    return { rates, error: null };
};
