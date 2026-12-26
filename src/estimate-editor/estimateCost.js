// src/estimate-editor/estimateCost.js
// 見積の材料原価と「かけられる人工」の純関数（docs/specs/estimate-material-cost.md）。
//
// 明細の行は cost を持つ（未設定は null / undefined）。形は DB の estimate_item_costs と同じ:
//   { coating_system_id, coating_system_name, paint_area, steps: [...], other_costs: [...], is_no_cost }
// 使用量と単価は入れた時点の写し。計算結果は保存せず、表示のたびにここで計算する。

import {
  ESTIMATE_COST_KIND, ESTIMATE_COST_METHOD, ITEM_SENTINEL, ITEM_TYPE,
  PAINT_PACKAGE_KIND, PAINT_SIZE_UNIT, PAINT_USAGE_BASIS,
} from '../utils/constants';
import { truncateYen } from '../utils/yenRounding';
import { getSeasonConfig } from '../utils/workTimeUtils';

/** 入力欄の値 → 0 以上の数。空・数でない・マイナスは null */
export const toCostNumber = (value) => {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const positive = (value) => { const n = toCostNumber(value); return n > 0 ? n : null; };

export const emptyCost = () => ({
  coating_system_id: null, coating_system_name: null, paint_area: null, steps: [], other_costs: [], is_no_cost: false,
});

/** 何も入っていない原価か（面積だけの行は、計算するものがないので未設定とみなす） */
export const isCostEmpty = (cost) => !cost || (!cost.is_no_cost && !cost.steps?.length && !cost.other_costs?.length);

// ============================================================
// 使用量
// ============================================================

/** 資料の回数（1回あたり・合計(2回) など）→ 1回あたりか合計か。書かれていなければ null */
export const usageBasisOf = (coats) => {
  if (coats === PAINT_USAGE_BASIS.PER_COAT) return PAINT_USAGE_BASIS.PER_COAT;
  return coats?.startsWith(PAINT_USAGE_BASIS.TOTAL) ? PAINT_USAGE_BASIS.TOTAL : null;
};

/** 「合計(1〜2回)」→ [1, 2]。合計でなければ null */
export const totalCoatsRange = (coats) => {
  if (usageBasisOf(coats) !== PAINT_USAGE_BASIS.TOTAL) return null;
  const numbers = (coats.match(/\d+/g) || []).map(Number);
  return numbers.length ? [numbers[0], numbers[numbers.length - 1]] : null;
};

/** 標準使用量の 1 行 → 工程に写す値。幅があれば上限を使う */
export const usageFromRate = (rate) => (rate ? {
  usage_rate: Number(rate.rate_max ?? rate.rate_min),
  usage_unit: rate.unit,
  usage_basis: usageBasisOf(rate.coats),
  coats: rate.coats ?? null,
  rate_min: Number(rate.rate_min),
  rate_max: rate.rate_max == null ? null : Number(rate.rate_max),
  is_manual_usage: false,
} : {
  usage_rate: null, usage_unit: 'kg/㎡', usage_basis: null, coats: null, rate_min: null, rate_max: null, is_manual_usage: false,
});

/** 使用量を kg/㎡ か L/㎡ にそろえる */
const normalizedUsage = ({ usage_rate: rate, usage_unit: unit }) => {
  const value = positive(rate);
  if (value == null) return null;
  const small = unit === 'g/㎡' || unit === 'mL/㎡';
  return { value: small ? value / 1000 : value, measure: unit === 'L/㎡' || unit === 'mL/㎡' ? 'L' : 'kg' };
};

// ============================================================
// 単価（容量の組）
// ============================================================

const SIZE_IN = { [PAINT_SIZE_UNIT.KG]: ['kg', 1], [PAINT_SIZE_UNIT.L]: ['L', 1], [PAINT_SIZE_UNIT.ML]: ['L', 0.001] };
const bySize = (a, b) => a.measure.localeCompare(b.measure) || b.size - a.size;

const toPart = (price) => {
  const [measure, rate] = SIZE_IN[price.size_unit] ?? [];
  const size = Number(price.size_value) * (rate ?? 0);
  return price.latest_price != null && measure && size > 0 ? { price, measure, size } : null;
};

const packageOf = ({ price: p }) => ({
  package_id: p.package_id, kind: p.kind, size_value: Number(p.size_value), size_unit: p.size_unit,
  price: Number(p.latest_price), price_date: p.latest_price_date ?? null,
});
const packageKey = (packages) => packages.map((p) => `${p.kind}:${Number(p.size_value)}${p.size_unit}`).join('+');

const optionOf = (parts) => {
  const size = parts.reduce((sum, p) => sum + p.size, 0);
  const per = (key) => (parts.some((p) => p.price[key] == null) ? null
    : parts.reduce((sum, p) => sum + Number(p.price[key]), 0) / size);
  const packages = parts.map(packageOf);
  return {
    key: packageKey(packages), packages, size, price_unit: parts[0].measure, unit_price: per('latest_price'),
    year_min: per('year_min_price'), year_max: per('year_max_price'),
    line_count: parts[0].price.line_count ?? 0,
  };
};

/**
 * 製品の仕入単価（paint_package_prices の行）から、計算に使える買い方の候補を作る。
 * - セットはそれだけで 1 つ
 * - 塗料と硬化剤（・粉末）を別々に買う製品は、大きい順に並べて同じ順番の缶を組にする。相手のいない缶は候補にしない
 * - 並びは仕入の行の多い順。先頭は、面積が分からないときの初期値
 */
export const buildPriceOptions = (prices = []) => {
  const of = (kind) => prices.filter((p) => p.kind === kind);
  const parts = (kind) => of(kind).map(toPart).filter(Boolean).sort(bySize);
  const sets = parts(PAINT_PACKAGE_KIND.SET).map((p) => optionOf([p]));
  // 単価や容量が読めない硬化剤でも、あれば 2 液とみなす（塗料だけの単価にしない）
  const partners = [PAINT_PACKAGE_KIND.HARDENER, PAINT_PACKAGE_KIND.POWDER].filter((kind) => of(kind).length > 0).map(parts);
  const paints = parts(PAINT_PACKAGE_KIND.PAINT).map((paint, i) => {
    const group = [paint, ...partners.map((list) => list[i])];
    return group.every((p) => p && p.measure === paint.measure) ? optionOf(group) : null;
  }).filter(Boolean);
  return [...sets, ...paints].sort((a, b) => b.line_count - a.line_count);
};

const priceFields = (option) => ({
  packages: option?.packages ?? [], unit_price: option?.unit_price ?? null, price_unit: option?.price_unit ?? 'kg', is_manual_price: false,
});

/** 工程に、選んだ買い方の単価を写す */
export const withPriceOption = (step, option) => ({ ...step, ...priceFields(option), is_auto_package: false });

/** 面積に塗るのに必要な量（kg か L）。面積・使用量・回数のどれかが決まっていなければ null */
export const requiredAmount = (step, area) => {
  const usage = normalizedUsage(step);
  const coats = step.usage_basis === PAINT_USAGE_BASIS.PER_COAT ? positive(step.coat_count) : step.usage_basis ? 1 : null;
  return usage && coats && area > 0 ? { value: usage.value * coats * area, measure: usage.measure } : null;
};

const sumBy = (list, key) => list.reduce((sum, x) => sum + x[key], 0);

/** 小数の誤差（28.000000000000004 など）で 1 缶多くならないように切り上げる */
const ceilAt = (n, scale = 1) => Math.ceil(Number((n * scale).toFixed(6))) / scale;

/** 工程で選んでいる容量（1 缶・1 セット・1 組の大きさと数え方）。容量が無い（単価を手で入れた）・単位が違うときは null */
const packOf = (step, measure) => {
  const packages = step.packages ?? [];
  const sizes = packages.map((p) => ({ measure: SIZE_IN[p.size_unit]?.[0], size: Number(p.size_value) * (SIZE_IN[p.size_unit]?.[1] ?? 0) }));
  const size = sizes.reduce((sum, p) => sum + p.size, 0);
  if (!(size > 0) || sizes.some((p) => p.measure !== measure)) return { size: null, counter: null };
  return { size, counter: packages.length > 1 ? '組' : packages[0].kind === PAINT_PACKAGE_KIND.SET ? 'セット' : '缶' };
};
const countCans = (value, size) => (size == null ? { cans: null, carry: null }
  : { cans: ceilAt(value / size, 100), carry: ceilAt(value / size) });

/**
 * 工程に必要な量と缶数。cans は小数 2 桁（切り上げ）、carry は搬入する数（1 缶単位に切り上げ）。ロスは見込まない
 * 塗料と硬化剤などを別々に買う製品は、1 缶ずつを 1 組と数える
 * @returns 必要量が分からなければ null。容量が無い（単価を手で入れた）・単位が違うときは、缶数を null にする
 */
export const requiredCans = (step, area) => {
  const need = requiredAmount(step, area);
  if (!need) return null;
  const pack = packOf(step, need.measure);
  return { ...need, ...pack, ...countCans(need.value, pack.size) };
};

/** 同じ製品・同じ容量を合わせて、搬入数と金額を出す。needs は [{ step, value, measure }]（減額の分は value がマイナス） */
const groupMaterials = (needs) => {
  const groups = new Map();
  for (const { step, value, measure } of needs) {
    const pack = packOf(step, measure);
    const key = [step.product_id ?? step.product_name, measure, pack.size == null ? '手入力' : packageKey(step.packages)].join('|');
    const group = groups.get(key) ?? { key, product_name: step.product_name, measure, ...pack, value: 0, parts: [] };
    group.value += value;
    group.parts.push({ value, price: Number(step.unit_price) });
    groups.set(key, group);
  }
  const yenOf = (n) => truncateYen(Number(n.toFixed(6)));
  return [...groups.values()].filter((g) => Math.abs(g.value) > 1e-9).map(({ parts, ...g }) => {
    const sign = Math.sign(g.value);
    const amount = Math.abs(g.value);
    const count = countCans(amount, g.size);
    // 入れた時期で単価の違う行が混ざるときは、使う量で平均した単価にする。ただし、別々に買う金額より高くはしない
    const price = parts.reduce((sum, x) => sum + Math.abs(x.value) * x.price, 0) / parts.reduce((sum, x) => sum + Math.abs(x.value), 0);
    const separate = parts.filter((x) => Math.sign(x.value) === sign)
      .reduce((sum, x) => sum + (g.size == null ? Math.abs(x.value) : countCans(Math.abs(x.value), g.size).carry * g.size) * x.price, 0);
    const cost = Math.min(separate, (count.carry == null ? amount : count.carry * g.size) * price);
    return {
      ...g, cans: count.cans, carry: count.carry == null ? null : sign * count.carry,
      can_price: g.size == null ? null : count.carry ? cost / count.carry : g.size * price,
      used: sign * yenOf(amount * price), cost: sign * yenOf(cost),
    };
  });
};

/** 合わせた塗料代を、使う量で分ける。ただし、その分だけを別に買う金額（separate）より多くは持たせない */
const shareCost = (cost, items) => {
  const sign = Math.sign(cost);
  if (items.some((x) => Math.sign(x.value) !== sign)) { // 減額の分が混ざるときは、別々の金額の割合で分ける
    const total = sumBy(items, 'separate');
    return items.map((x) => (total ? (x.separate * cost) / total : 0));
  }
  const shares = items.map(() => 0);
  let open = items.map((_, i) => i);
  let left = Math.abs(cost);
  while (open.length) {
    const amount = open.reduce((sum, i) => sum + Math.abs(items[i].value), 0);
    const part = (i) => (left * Math.abs(items[i].value)) / amount;
    const full = open.filter((i) => part(i) > Math.abs(items[i].separate) + 1e-6);
    (full.length ? full : open).forEach((i) => { shares[i] = sign * (full.length ? Math.abs(items[i].separate) : part(i)); });
    if (!full.length) break;
    left -= full.reduce((sum, i) => sum + Math.abs(items[i].separate), 0);
    open = open.filter((i) => !full.includes(i));
  }
  return shares;
};

/** 自動で選んだ工程の容量を、合わせた量で選び直す。候補は、入れた時点の写し（auto_options）のうち一番新しいもの */
const repickTogether = (needs) => {
  const autos = needs.filter(({ step }) => step.is_auto_package && step.auto_options?.length);
  const value = sumBy(autos, 'value');
  if (autos.length < 2 || !(value > 0)) return null;
  const dateOf = ({ step }) => step.auto_options.flatMap((o) => o.packages.map((p) => p.price_date ?? '')).sort().pop() ?? '';
  const { auto_options: options } = autos.reduce((a, b) => (dateOf(b) > dateOf(a) ? b : a)).step;
  const option = pickPriceOption(options, { value, measure: autos[0].measure });
  return needs.map((n) => (autos.includes(n) ? { ...n, step: { ...n.step, ...priceFields(option) } } : n));
};

/** 塗料ごとの搬入数と金額（materials）と、entries の 1 件ずつに分けた塗料代（shares） */
const planPaint = (entries) => {
  const shares = entries.map(() => 0);
  const products = new Map();
  entries.forEach(({ step, area, weight = 1 }, index) => {
    const need = requiredAmount(step, area);
    if (!need || !weight) return;
    const key = `${step.product_id ?? step.product_name}|${need.measure}`;
    products.set(key, [...(products.get(key) ?? []), { index, step, value: need.value * weight, measure: need.measure }]);
  });
  const materials = [...products.values()].flatMap((needs) => {
    const own = groupMaterials(needs);
    const together = repickTogether(needs);
    const picked = together ? groupMaterials(together) : own;
    const best = sumBy(picked, 'cost') < sumBy(own, 'cost') ? picked : own;
    const items = needs.map((n) => ({ value: n.value, separate: sumBy(groupMaterials([n]), 'cost') }));
    shareCost(sumBy(best, 'cost'), items).forEach((share, i) => { shares[needs[i].index] = share; });
    return best;
  });
  return { materials, shares };
};

/**
 * 塗料ごとの必要量・搬入数と塗料代。塗料代は、搬入する缶をすべて買う金額（搬入数 × 1 缶の値段）。
 * - 同じ製品・同じ容量は合わせてから缶数を切り上げる（行や工程ごとに切り上げると、買う数より多くなる）
 * - 自動で選んだ容量は、合わせた量で選び直したほうが安ければ、そちらにする（小さい行ごとの小缶を、大缶にまとめる）
 * - 単価を手で入れた工程は容量が分からないので、使う量で計算する
 * @param entries [{ step, area, weight }]  weight は見積の合計に入る倍率（減額ならマイナス）
 * @returns [{ key, product_name, value, measure, size, counter, cans, carry, can_price, used, cost }]  used は使う量だけの金額
 */
export const paintMaterials = (entries) => planPaint(entries).materials;

/**
 * 必要量に合う買い方。必要量が入る一番小さい容量、どれにも入らなければ一番大きい容量を選ぶ。
 * 同じくらいの容量（±20%）が並ぶときは、必要量の入るもののうち仕入の多いほうにする。必要量が分からなければ、仕入の一番多いもの
 */
export const pickPriceOption = (options, need) => {
  const list = need ? options.filter((o) => o.price_unit === need.measure) : [];
  if (!list.length) return options[0];
  const bySizeAsc = [...list].sort((a, b) => a.size - b.size);
  const holds = (o) => o.size >= need.value - 1e-6;
  const fit = bySizeAsc.find(holds);
  const target = fit ?? bySizeAsc[bySizeAsc.length - 1];
  return list.find((o) => (!fit || holds(o)) && Math.abs(o.size - target.size) <= target.size * 0.2); // options は仕入の多い順
};

/** 自動で選ぶときの候補の写し。見積全体で容量を選び直すときに使う（あとの仕入で、保存した見積の金額が変わらないように持っておく） */
const autoOptionsOf = (options) => options.map(({ packages, size, price_unit, unit_price }) => ({ packages, size, price_unit, unit_price }));
const sameAutoOptions = (a = [], b = []) => {
  const textOf = (list) => list.map((o) => `${packageKey(o.packages)}=${o.unit_price}`).sort().join();
  return textOf(a) === textOf(b);
};

/** 自動で選んだ容量（is_auto_package）を、今の面積・使用量・回数に合わせて選び直す。自分で選んだ容量や手入力の単価は変えない */
export const autoPackages = (steps, area, optionsByProduct) => {
  const next = steps.map((step) => {
    if (!step.is_auto_package) return step;
    const options = optionsByProduct.get(step.product_id) ?? [];
    const option = pickPriceOption(options, requiredAmount(step, area));
    return !option || option.key === packageKey(step.packages ?? []) ? step : { ...step, ...priceFields(option), auto_options: autoOptionsOf(options) };
  });
  return next.some((s, i) => s !== steps[i]) ? next : steps;
};

/** ほかの容量と比べて単価がおかしいか（どの大きい缶よりも割安、または大きい缶なのに 1 缶の値段が小さい缶と同じ以下） */
export const isOddPrice = (option, options) => {
  const same = options.filter((o) => o.price_unit === option.price_unit);
  const larger = same.filter((o) => o.size > option.size * 1.2);
  return (larger.length > 0 && larger.every((o) => o.unit_price > option.unit_price))
    || same.some((o) => o.size < option.size * 0.8 && o.unit_price * o.size >= option.unit_price * option.size);
};

/** 工程が使っている買い方と同じ候補（なければ undefined） */
export const currentPriceOption = (step, options) => {
  const key = packageKey(step.packages ?? []);
  return key && !step.is_manual_price ? options.find((o) => o.key === key) : undefined;
};

/** 製品 id → 買い方の候補 */
export const groupPriceOptions = (prices) => {
  const groups = new Map();
  for (const price of prices) groups.set(price.product_id, [...(groups.get(price.product_id) ?? []), price]);
  return new Map([...groups].map(([id, list]) => [id, buildPriceOptions(list)]));
};

// ============================================================
// 工程
// ============================================================

const baseStep = (product, coatCount) => ({
  process_role_id: product.process_role?.id ?? product.process_role_id ?? null,
  process_role_name: product.process_role?.name ?? null,
  product_id: product.id,
  product_name: product.name,
  coat_count: coatCount,
  ...usageFromRate(product.usageRates?.[0]),
});
const withAutoPackage = (step, options, area) => ({
  ...step, ...priceFields(pickPriceOption(options, requiredAmount(step, area))), is_auto_package: options.length > 0, auto_options: autoOptionsOf(options),
});
/** 製品 → 工程。使用量は先頭（代表）の値、単価は面積に合う容量の最新 */
export const stepFromProduct = (product, options = [], coatCount = 1, area = null) => withAutoPackage(baseStep(product, coatCount), options, area);

/** 使う量での工程の材料費（円/㎡）。計算できなければ missing に足りないものを返す */
export const calcStep = (step) => {
  const missing = [];
  const usage = normalizedUsage(step);
  const coats = positive(step.coat_count);
  const price = toCostNumber(step.unit_price);
  if (!usage) missing.push('使用量');
  if (usage && !step.usage_basis) missing.push('1回あたりか合計か');
  if (step.usage_basis === PAINT_USAGE_BASIS.PER_COAT && !coats) missing.push('回数');
  if (price == null) missing.push('単価');
  if (usage && price != null && usage.measure !== (step.price_unit || 'kg')) missing.push('単位のそろった単価');
  if (missing.length) return { perArea: null, missing };
  return { perArea: usage.value * (step.usage_basis === PAINT_USAGE_BASIS.PER_COAT ? coats : 1) * price, missing };
};

const oneYearBefore = (today) => `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;

/** 確かめてほしいこと（計算はできる） */
export const stepWarnings = (step, today) => {
  const list = [];
  if (!step.is_manual_usage && step.rate_max != null && step.rate_min > 0 && step.rate_max >= step.rate_min * 2) {
    list.push(`使用量の幅が大きいので確認（資料は${step.rate_min}〜${step.rate_max}）`);
  }
  const range = step.usage_basis === PAINT_USAGE_BASIS.TOTAL && !step.is_manual_usage ? totalCoatsRange(step.coats) : null;
  const coats = positive(step.coat_count);
  if (range && coats && (coats < range[0] || coats > range[1])) list.push(`使用量は${step.coats}の値です。回数が違います`);
  else if (range && range[0] !== range[1]) list.push(`使用量は${step.coats}の値です`);
  const dates = step.is_manual_price ? [] : (step.packages ?? []).map((p) => p.price_date).filter(Boolean).sort();
  if (dates.length && dates[0] < oneYearBefore(today)) list.push(`古い単価（${dates[0]}の仕入）`);
  return list;
};

// ============================================================
// 行
// ============================================================

/** 面積の単位か（㎡・m2・m²） */
export const isAreaUnit = (unit) => String(unit ?? '').normalize('NFKC').trim().toLowerCase() === 'm2';

/** 塗る面積。入力があればそれ、なければ単位が㎡の行の数量 */
export const areaOf = (row) => toCostNumber(row.cost?.paint_area) ?? (isAreaUnit(row.unit) ? positive(row.quantity) : null);

const amountOf = (row) => (row.amount === '' || row.amount == null ? 0 : Number(row.amount) || 0);

export const COST_STATUS = { UNSET: 'unset', INCOMPLETE: 'incomplete', OK: 'ok' };

/**
 * 1 行の原価。row は計算エンジンでリンクを解決した行。
 * status: unset（未設定）/ incomplete（足りないものがあり計算できない）/ ok
 */
export const calcRowCost = (row) => {
  const amount = amountOf(row);
  const { cost } = row;
  const base = { status: COST_STATUS.OK, amount, area: areaOf(row), perArea: 0, paint: 0, paintUsed: 0, paintSeparate: 0, materials: [], material: 0, outsource: 0, cost: 0, remaining: amount, missing: [] };
  if (isCostEmpty(cost)) return amount < 0 ? base : { ...base, status: COST_STATUS.UNSET }; // 値引きの行は必ず集計に入れる
  if (cost.is_no_cost) return base;

  const missing = new Set();
  for (const step of cost.steps ?? []) calcStep(step).missing.forEach((m) => missing.add(m));
  const others = cost.other_costs ?? [];
  const needsArea = (cost.steps?.length ?? 0) > 0 || others.some((c) => c.method === ESTIMATE_COST_METHOD.PER_AREA);
  if (needsArea && base.area == null) missing.add('塗る面積');
  if (others.some((c) => toCostNumber(c.amount) == null)) missing.add('その他の費用の金額');
  if (missing.size) return { ...base, status: COST_STATUS.INCOMPLETE, missing: [...missing] };

  const sumOf = (kind) => others.filter((c) => c.kind === kind).reduce((sum, c) =>
    sum + truncateYen(Number(c.amount) * (c.method === ESTIMATE_COST_METHOD.PER_AREA ? base.area : 1)), 0);
  const entries = (cost.steps ?? []).map((step) => ({ step, area: base.area }));
  const materials = paintMaterials(entries);
  const paintSeparate = entries.reduce((sum, entry) => sum + sumBy(paintMaterials([entry]), 'cost'), 0);
  const paint = sumBy(materials, 'cost');
  const material = sumOf(ESTIMATE_COST_KIND.MATERIAL);
  const outsource = sumOf(ESTIMATE_COST_KIND.OUTSOURCE);
  const total = paint + material + outsource;
  return {
    ...base, perArea: base.area > 0 ? paint / base.area : 0, paint, paintUsed: sumBy(materials, 'used'), paintSeparate, materials, material, outsource, cost: total, remaining: amount - total,
  };
};

/** 材料費率（塗料代と材料の費用 ÷ 金額）。金額が 0 以下なら null */
export const materialRate = ({ amount, paint, material }) => (amount > 0 ? (paint + material) / amount : null);

const isLinked = (row) => row.linked_sheet_id != null || row.linked_category_item_id != null;

/** 原価を入れられる行か（工種・コメント・空行・リンク行は入れない） */
export const canHaveCost = (row) => row?.item_type === ITEM_TYPE.ITEM && !isLinked(row)
  && row.category_symbol !== ITEM_SENTINEL.COMMENT && row.category_symbol !== ITEM_SENTINEL.BLANK;

/** 原価の一覧に出す行か（金額も原価もない行は数えない） */
export const isCostTarget = (row) => canHaveCost(row) && (amountOf(row) !== 0 || !isCostEmpty(row.cost));

/**
 * 明細の行が、見積の合計（トップシート）に何回分入っているか。_uid → 倍率。
 * 内訳のシートや工種は、リンクしている行の数量だけ合計に入る（数量 2 の行から引けば 2 回分）。
 */
export const contributionWeights = (sheets, rows) => {
  const topId = sheets[0]?.id;
  const catKeys = new Map(); // 工種の参照（id・_tempId・_uid）→ 工種の _uid
  const catOf = new Map(); // 明細の _uid → 工種の _uid
  const current = new Map();
  for (const row of rows) {
    if (row.item_type === ITEM_TYPE.CATEGORY) {
      current.set(row.sheet_id, row._uid);
      [row.id, row._tempId, row._uid].filter((k) => k != null).forEach((k) => catKeys.set(String(k), row._uid));
    } else catOf.set(row._uid, current.get(row.sheet_id) ?? null);
  }
  const sheetLinks = new Map();
  const catLinks = new Map();
  const add = (map, key, row) => map.set(key, [...(map.get(key) ?? []), row]);
  for (const row of rows) {
    if (row.item_type !== ITEM_TYPE.ITEM) continue;
    const cat = row.linked_category_item_id == null ? null : catKeys.get(String(row.linked_category_item_id));
    if (cat) add(catLinks, cat, row);
    else if (row.linked_sheet_id != null) add(sheetLinks, row.linked_sheet_id, row);
  }
  const memo = new Map();
  const weightOf = (row) => {
    if (memo.has(row._uid)) return memo.get(row._uid);
    memo.set(row._uid, 0); // 循環しているリンクは 0（計算エンジンと同じ）
    let weight = row.sheet_id === topId ? 1 : 0;
    for (const link of sheetLinks.get(row.sheet_id) ?? []) {
      weight += weightOf(link) * (link.quantity === '' || link.quantity == null ? 1 : Number(link.quantity) || 0);
    }
    for (const link of catLinks.get(catOf.get(row._uid)) ?? []) weight += weightOf(link);
    memo.set(row._uid, weight);
    return weight;
  };
  return new Map(rows.filter((r) => r.item_type === ITEM_TYPE.ITEM).map((r) => [r._uid, weightOf(r)]));
};

/**
 * 見積全体の集計。原価を入れた行・費用なしの行・マイナスの行だけを足し、残りは数だけ返す。
 * 塗料は、行をまたいで同じ製品・容量を合わせてから搬入数を出す。そのため、塗料代は行ごとの塗料代の合計（paintSeparate）以下になる。
 * rowPaint は、その塗料代を行に分けた額（_uid → 円。丸めない）。
 * 合計に入っていない行（どこからも参照されていない内訳のシート）は足さず、数だけ outsideRows に返す。
 */
export const summarizeCosts = (sheets, rows) => {
  const weights = contributionWeights(sheets, rows);
  const entries = [];
  const total = { amount: 0, paint: 0, paintUsed: 0, paintSeparate: 0, materials: [], rowPaint: new Map(), material: 0, outsource: 0, cost: 0, remaining: 0, targetRows: 0, countedRows: 0, incompleteRows: 0, outsideRows: 0 };
  for (const row of rows) {
    const weight = weights.get(row._uid) ?? 0;
    if (!isCostTarget(row)) continue;
    if (!weight) { total.outsideRows += 1; continue; }
    const result = calcRowCost(row);
    total.targetRows += 1;
    if (result.status === COST_STATUS.INCOMPLETE) total.incompleteRows += 1;
    if (result.status !== COST_STATUS.OK) continue;
    total.countedRows += 1;
    for (const key of ['amount', 'material', 'outsource']) total[key] += truncateYen(result[key] * weight);
    total.paintSeparate += truncateYen(result.paint * weight);
    if (!row.cost?.is_no_cost) (row.cost?.steps ?? []).forEach((step) => entries.push({ uid: row._uid, step, area: result.area, weight }));
  }
  const { materials, shares } = planPaint(entries);
  entries.forEach(({ uid, weight }, i) => total.rowPaint.set(uid, (total.rowPaint.get(uid) ?? 0) + shares[i] / weight));
  total.materials = materials;
  total.paint = sumBy(total.materials, 'cost');
  total.paintUsed = sumBy(total.materials, 'used');
  total.cost = total.paint + total.material + total.outsource;
  total.remaining = total.amount - total.cost;
  return total;
};

/**
 * 見積の中での 1 行の原価。同じ塗料をほかの行と分け合うときは、塗料代をこの行の分にする（total は summarizeCosts の結果）。
 * 行だけで缶を切り上げると、小さい行が缶を丸ごと負担して、赤字に見えるため。paintAlone はこの行だけで買う金額
 */
export const calcSharedRowCost = (row, total) => {
  const result = calcRowCost(row);
  const share = total.rowPaint.get(row._uid);
  if (result.status !== COST_STATUS.OK || share == null) return result;
  const paint = truncateYen(Number(share.toFixed(6)));
  if (paint >= result.paint) return result;
  const cost = paint + result.material + result.outsource;
  return { ...result, paint, paintAlone: result.paint, perArea: result.area > 0 ? paint / result.area : 0, cost, remaining: result.amount - cost };
};

/**
 * 残りの金額でかけられる時間と人工（丸めない）。単価が分からなければ null
 * @param laborRate { ninkuPrice, hourlyWage }  見積の 1 人工あたりの単価（円）。未設定なら工事の人工費用（円/時間）で計算する
 */
export const laborBudget = (remaining, laborRate, issueDate) => {
  const dayHours = getSeasonConfig(issueDate).scheduledWorkHours;
  const ninkuPrice = Number(laborRate?.ninkuPrice) || Number(laborRate?.hourlyWage) * dayHours;
  if (!(ninkuPrice > 0)) return null;
  const ninku = remaining / ninkuPrice;
  return { ninku, hours: ninku * dayHours };
};

// ============================================================
// 塗装仕様
// ============================================================

/** 登録済みの仕様 → 原価の工程。使用量は仕様に保存した値を優先し、単価は面積に合う容量の最新 */
export const stepsFromSystem = (system, productById, optionsByProduct, area = null) => (system.steps ?? []).map((s) => {
  const product = productById.get(s.product_id) ?? { ...s.product, id: s.product_id, name: s.product?.name ?? '（削除された製品）' };
  const step = baseStep(product, s.coat_count ?? 1);
  const priced = (next) => withAutoPackage(next, optionsByProduct.get(s.product_id) ?? [], area);
  const own = { process_role_id: s.process_role_id, process_role_name: s.process_role?.name ?? step.process_role_name };
  if (s.usage_rate == null) return priced({ ...step, ...own });
  const same = (product.usageRates ?? []).map(usageFromRate).find((u) =>
    u.usage_rate === Number(s.usage_rate) && u.usage_unit === s.usage_unit && (u.usage_basis === s.usage_basis || !u.usage_basis));
  return priced({
    ...step, ...(same ?? { ...usageFromRate(null), is_manual_usage: true }), ...own,
    usage_rate: Number(s.usage_rate), usage_unit: s.usage_unit, usage_basis: s.usage_basis,
  });
});

/** 原価の工程 → 仕様に保存する構成行（単価は入れない） */
export const systemStepsOf = (steps) => steps.map((s) => ({
  process_role_id: s.process_role_id, product_id: s.product_id, coat_count: Math.max(1, Math.round(positive(s.coat_count) ?? 1)),
  usage_rate: positive(s.usage_rate), usage_unit: s.usage_unit ?? null, usage_basis: s.usage_basis ?? null,
}));

/** 同じ製品・回数を同じ順に並べた仕様（なければ undefined） */
export const findSameSystem = (steps, systems) => {
  const keyOf = (list) => list.map((s) => `${s.product_id}x${Number(s.coat_count ?? 1)}`).join('/');
  const key = keyOf(systemStepsOf(steps));
  return systems.find((system) => keyOf(system.steps ?? []) === key);
};

// ============================================================
// 最新の単価に更新
// ============================================================

/**
 * uids（null なら全部）の行の単価を、同じ買い方の最新にする。手で入れた単価と、同じ買い方が見つからない工程は変えない。
 * @returns {{ items, changedSteps }} 変わらなければ items は同じ配列
 */
export const refreshPrices = (items, uids, optionsByProduct) => {
  let changedSteps = 0;
  const next = items.map((row) => {
    if ((uids && !uids.has(row._uid)) || !row.cost?.steps?.length) return row;
    let changed = 0;
    const steps = row.cost.steps.map((step) => {
      const options = optionsByProduct.get(step.product_id) ?? [];
      const option = currentPriceOption(step, options);
      const isSame = !option || (option.unit_price === step.unit_price
        && option.packages.every((p, i) => p.price === step.packages[i].price && p.price_date === step.packages[i].price_date)
        && (!step.is_auto_package || sameAutoOptions(step.auto_options, options)));
      if (isSame) return step;
      changed += 1;
      return { ...step, ...priceFields(option), ...(step.is_auto_package ? { auto_options: autoOptionsOf(options) } : {}) };
    });
    if (!changed) return row;
    changedSteps += changed;
    return { ...row, cost: { ...row.cost, steps } };
  });
  return { items: changedSteps ? next : items, changedSteps };
};

// ============================================================
// 保存
// ============================================================

/** 保存する行の cost。原価のない行・原価を持てない行は null */
export const toCostPayload = (row) => {
  const { cost } = row;
  const isPlainItem = row.item_type === ITEM_TYPE.ITEM && row.category_symbol !== ITEM_SENTINEL.COMMENT && row.category_symbol !== ITEM_SENTINEL.BLANK;
  if (!isPlainItem || isCostEmpty(cost)) return null;
  if (cost.is_no_cost) return { ...emptyCost(), paint_area: toCostNumber(cost.paint_area), is_no_cost: true };
  return {
    coating_system_id: cost.coating_system_id ?? null,
    coating_system_name: cost.coating_system_name ?? null,
    paint_area: toCostNumber(cost.paint_area),
    steps: (cost.steps ?? []).map(({ auto_options, ...s }) => ({
      ...s, ...(s.is_auto_package && auto_options ? { auto_options } : {}), usage_rate: positive(s.usage_rate), coat_count: positive(s.coat_count), unit_price: toCostNumber(s.unit_price),
    })),
    other_costs: (cost.other_costs ?? []).map((c) => ({ ...c, amount: toCostNumber(c.amount) })),
    is_no_cost: false,
  };
};

/** DB から読んだ estimate_item_costs → 画面の cost。なければ undefined */
export const costFromDb = (record) => (record ? {
  coating_system_id: record.coating_system_id,
  coating_system_name: record.coating_system_name,
  paint_area: record.paint_area == null ? null : Number(record.paint_area),
  steps: record.steps ?? [],
  other_costs: record.other_costs ?? [],
  is_no_cost: record.is_no_cost,
} : undefined);
