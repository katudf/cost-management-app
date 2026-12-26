import { describe, expect, it } from 'vitest';
import {
  COST_STATUS, areaOf, autoPackages, buildPriceOptions, calcRowCost, calcSharedRowCost, calcStep, contributionWeights, costFromDb, currentPriceOption, emptyCost,
  findSameSystem, groupPriceOptions, isAreaUnit, isOddPrice, laborBudget, paintMaterials, pickPriceOption, requiredAmount, requiredCans, materialRate, refreshPrices, stepFromProduct, stepWarnings,
  stepsFromSystem, summarizeCosts, systemStepsOf, toCostNumber, toCostPayload, totalCoatsRange, usageBasisOf, usageFromRate, withPriceOption,
} from './estimateCost';
import { computeEstimateCalc } from './estimateCalc';

const price = (kind, size, latest, over = {}) => ({
  package_id: 1, product_id: 10, kind, size_value: size, size_unit: 'kg', latest_price: latest, latest_price_date: '2026-12-01',
  year_min_price: latest, year_max_price: latest, line_count: 1, ...over,
});
const step = (over) => ({
  product_id: 10, product_name: '上塗A', usage_rate: 0.15, usage_unit: 'kg/㎡', usage_basis: '1回あたり', coat_count: 2,
  unit_price: 1000, price_unit: 'kg', packages: [], ...over,
});
const row = (over) => ({ _uid: 'r1', sheet_id: 'top', item_type: 'item', name: '外壁', quantity: 100, unit: '㎡', unit_price: 2100, amount: 210000, ...over });
const cost = (over) => ({ ...emptyCost(), ...over });

describe('使用量', () => {
  it('幅があれば上限を使い、回数の書き方で 1回あたり・合計・不明を分ける', () => {
    expect(usageFromRate({ rate_min: '0.12', rate_max: '0.15', unit: 'kg/㎡', coats: '1回あたり' }))
      .toMatchObject({ usage_rate: 0.15, usage_basis: '1回あたり', rate_min: 0.12, rate_max: 0.15 });
    expect(usageFromRate({ rate_min: 0.3, rate_max: null, unit: 'kg/㎡', coats: '合計(2回)' })).toMatchObject({ usage_rate: 0.3, usage_basis: '合計' });
    expect(usageBasisOf(null)).toBeNull();
    expect([totalCoatsRange('合計(1〜2回)'), totalCoatsRange('合計(3回)'), totalCoatsRange('1回あたり')]).toEqual([[1, 2], [3, 3], null]);
  });
  it('1回あたりだけ回数を掛け、g は kg にそろえる', () => {
    expect(calcStep(step()).perArea).toBeCloseTo(300);
    expect(calcStep(step({ usage_basis: '合計' })).perArea).toBeCloseTo(150);
    expect(calcStep(step({ usage_rate: 150, usage_unit: 'g/㎡' })).perArea).toBeCloseTo(300);
  });
  it('足りないものがあれば計算せず、何が足りないかを返す', () => {
    expect(calcStep(step({ usage_basis: null }))).toEqual({ perArea: null, missing: ['1回あたりか合計か'] });
    expect(calcStep(step({ usage_rate: null, unit_price: null })).missing).toEqual(['使用量', '単価']);
    expect(calcStep(step({ coat_count: null })).missing).toEqual(['回数']);
    expect(calcStep(step({ usage_unit: 'L/㎡' })).missing).toEqual(['単位のそろった単価']); // kg と L は換算しない
    expect(calcStep(step({ usage_unit: 'mL/㎡', usage_rate: 200, price_unit: 'L' })).perArea).toBeCloseTo(400);
    expect(calcStep(step({ unit_price: 0 })).perArea).toBe(0); // 支給品
  });
});

describe('仕入単価の候補', () => {
  it('セットと 1 液の塗料はそのまま、仕入の多いものを先頭にする', () => {
    const options = buildPriceOptions([price('セット', 5, 8350), price('セット', 25, 19600, { line_count: 9 })]);
    expect(options.map((o) => [o.key, o.unit_price])).toEqual([['セット:25kg', 784], ['セット:5kg', 1670]]);
  });
  it('主剤と硬化剤は、大缶同士・小缶同士を組にする', () => {
    const options = buildPriceOptions([
      price('塗料', 2.7, 9000), price('硬化剤', 1.5, 6000), price('塗料', 13.5, 39000, { line_count: 5 }), price('硬化剤', 0.3, 1500),
    ]);
    expect(options.map((o) => [o.key, o.unit_price])).toEqual([['塗料:13.5kg+硬化剤:1.5kg', 3000], ['塗料:2.7kg+硬化剤:0.3kg', 3500]]);
  });
  it('組にできない塗料は候補にしない（塗料だけの単価で安く出さない）', () => {
    expect(buildPriceOptions([price('塗料', 1, 3000), price('硬化剤', 20, 200, { size_unit: 'mL' })])).toEqual([]);
    expect(buildPriceOptions([price('塗料', 1, 3000), price('硬化剤', null, 200)])).toEqual([]);
    expect(buildPriceOptions([price('硬化剤', 10, 3000)])).toEqual([]);
    expect(buildPriceOptions([price('塗料', 14, 3000), price('塗料', 3, 900), price('硬化剤', 1, 700)])).toHaveLength(1);
  });
  it('粉末まで分かれた 3 つの組と、直近1年の幅', () => {
    const [option] = buildPriceOptions([
      price('塗料', 1, 1000), price('硬化剤', 0.5, 1000), price('粉末', 3.5, 8000, { year_min_price: 7000, year_max_price: 9000 }),
    ]);
    expect(option).toMatchObject({ unit_price: 2000, year_min: 1800, year_max: 2200 });
    expect(buildPriceOptions([price('セット', 10, 1000, { year_min_price: null, year_max_price: null })])[0]).toMatchObject({ year_min: null });
  });
  it('単価や容量のないものは候補にしない', () => {
    expect(buildPriceOptions([price('塗料', null, 100), price('塗料', 10, null)])).toEqual([]);
    expect(buildPriceOptions()).toEqual([]);
  });
});

describe('面積に合う容量', () => {
  const big = price('塗料', 15, 9000, { line_count: 1 });
  const small = price('塗料', 4, 8000, { line_count: 9 });
  const options = buildPriceOptions([big, small]);
  const keyFor = (kg, list = options) => pickPriceOption(list, { value: kg, measure: 'kg' }).key;
  it('必要量は、1回あたりだけ回数を掛ける。決まっていないものがあれば null', () => {
    expect(requiredAmount(step(), 100).value).toBeCloseTo(30);
    expect(requiredAmount(step({ usage_basis: '合計' }), 100).value).toBeCloseTo(15);
    expect(requiredAmount(step({ usage_rate: 200, usage_unit: 'mL/㎡', coat_count: 1 }), 10)).toEqual({ value: 2, measure: 'L' });
    for (const [over, area] of [[{}, null], [{ usage_rate: null }, 100], [{ usage_basis: null }, 100], [{ coat_count: null }, 100]]) expect(requiredAmount(step(over), area)).toBeNull();
  });
  it('必要な量を容量で割り、搬入数は 1 缶単位に切り上げる', () => {
    const pack = (kind, size_value, size_unit = 'kg') => ({ kind, size_value, size_unit });
    const cans = (packages, area = 200, over = {}) => requiredCans(step({ usage_rate: 0.14, coat_count: 1, packages, ...over }), area);
    expect(cans([pack('塗料', 16)])).toMatchObject({ size: 16, counter: '缶', cans: 1.75, carry: 2 });
    expect(cans([pack('塗料', 16)]).value).toBeCloseTo(28);
    expect(cans([pack('塗料', 14)])).toMatchObject({ cans: 2, carry: 2 }); // 28.000000000000004 ÷ 14 でも 3 缶にしない
    expect(cans([pack('塗料', 16)], 115)).toMatchObject({ cans: 1.01, carry: 2 }); // 1.006 缶を「1缶」と見せない
    expect(cans([pack('セット', 15)], 10)).toMatchObject({ counter: 'セット', carry: 1 });
    expect(cans([pack('塗料', 14.4), pack('硬化剤', 1.6)])).toMatchObject({ size: 16, counter: '組', carry: 2 });
    expect(cans([pack('塗料', 500, 'mL')], 10, { usage_unit: 'L/㎡' })).toMatchObject({ size: 0.5, carry: 3 });
    // 容量が無い・単位が違うときは量だけ。面積が分からなければ何も出さない
    for (const packages of [[], [pack('塗料', 4, 'L')], [pack('塗料', null)]]) expect(cans(packages)).toMatchObject({ measure: 'kg', carry: null });
    expect(cans([pack('塗料', 16)], null)).toBeNull();
  });
  it('入る一番小さい容量、入らなければ一番大きい容量。仕入の回数には左右されない', () => {
    expect([1, 4, 4.1, 15, 200].map((kg) => keyFor(kg))).toEqual(['塗料:4kg', '塗料:4kg', '塗料:15kg', '塗料:15kg', '塗料:15kg']);
    expect(pickPriceOption(options, null).key).toBe('塗料:4kg'); // 面積が分からなければ、仕入の多いもの
    expect(pickPriceOption([], { value: 1, measure: 'kg' })).toBeUndefined();
  });
  it('同じくらいの容量なら仕入の多いほう。単位の違う容量は、同じ単位があれば選ばない', () => {
    const similar = buildPriceOptions([price('塗料', 15, 9000, { line_count: 6 }), price('塗料', 16, 13000, { line_count: 33 })]);
    expect(keyFor(14, similar)).toBe('塗料:16kg');
    const often15 = buildPriceOptions([price('塗料', 15, 15000, { line_count: 30 }), price('塗料', 16, 16000, { line_count: 2 })]);
    expect([14, 15, 15.5, 100].map((kg) => keyFor(kg, often15))).toEqual(['塗料:15kg', '塗料:15kg', '塗料:16kg', '塗料:15kg']); // 入りきらない 15kg にしない
    const mixed = buildPriceOptions([price('塗料', 4, 100, { size_unit: 'L', line_count: 9 }), big]);
    expect(keyFor(1, mixed)).toBe('塗料:15kg');
    expect(pickPriceOption(mixed, { value: 1, measure: 'L' }).key).toBe('塗料:4L');
  });
  it('自動で選んだ容量だけを、面積に合わせて選び直す', () => {
    const map = new Map([[10, options]]);
    const auto = stepFromProduct({ id: 10, name: 'x', usageRates: [{ rate_min: 0.1, rate_max: null, unit: 'kg/㎡', coats: '1回あたり' }] }, options, 1, 10);
    expect(auto).toMatchObject({ is_auto_package: true, unit_price: 2000 });
    const chosen = withPriceOption(auto, options[0]);
    const manual = { ...auto, packages: [], unit_price: 5, is_manual_price: true, is_auto_package: false };
    const next = autoPackages([auto, chosen, manual, step()], 100, map);
    expect(next.map((s) => s.unit_price)).toEqual([600, 2000, 5, 1000]);
    expect(autoPackages(next, 100, map)).toBe(next); // 変わらなければ同じ配列
    expect(stepsFromSystem({ steps: [{ product_id: 10, coat_count: 1 }] }, new Map([[10, { id: 10, name: 'x', usageRates: [{ rate_min: 0.1, rate_max: null, unit: 'kg/㎡', coats: '1回あたり' }] }]]), map, 100)[0].unit_price).toBe(600);
  });
  it('小さい缶のほうが割安・大きい缶が小さい缶と同じ値段なら、単価を疑う', () => {
    const odd = (list) => { const o = buildPriceOptions(list); return o.map((x) => [x.key, isOddPrice(x, o)]); };
    expect(odd([big, small]).every(([, v]) => !v)).toBe(true);
    expect(odd([price('セット', 15, 15000, { line_count: 2 }), price('セット', 4, 1000)])).toEqual([['セット:15kg', false], ['セット:4kg', true]]);
    expect(odd([price('塗料', 16, 20000, { line_count: 2 }), price('塗料', 4, 20000)])).toEqual([['塗料:16kg', true], ['塗料:4kg', false]]);
    // 大きい缶の片方だけが高いときは、小さい缶を疑わない
    expect(odd([price('塗料', 4, 8000, { line_count: 3 }), price('塗料', 16, 16000, { line_count: 2 }), price('塗料', 15, 45000)]).every(([, v]) => !v)).toBe(true);
  });
});

describe('注意の印', () => {
  const warn = (over) => stepWarnings(step(over), '2026-12-26');
  it('幅が 2 倍以上・回数の違い・1年より前の単価', () => {
    expect(warn({ rate_min: 0.1, rate_max: 0.2 })[0]).toContain('幅が大きい');
    expect(warn({ rate_min: 0.12, rate_max: 0.15 })).toEqual([]);
    expect(warn({ rate_min: 0.1, rate_max: 0.5, is_manual_usage: true })).toEqual([]);
    expect(warn({ usage_basis: '合計', coats: '合計(2回)', coat_count: 1 })[0]).toContain('回数が違います');
    expect(warn({ usage_basis: '合計', coats: '合計(2回)' })).toEqual([]);
    expect(warn({ usage_basis: '合計', coats: '合計(2〜3回)' })[0]).toContain('合計(2〜3回)の値');
    expect(warn({ packages: [{ price_date: '2025-12-25' }, { price_date: '2026-12-01' }] })[0]).toContain('古い単価（2025-12-25');
    expect(warn({ packages: [{ price_date: '2025-12-26' }] })).toEqual([]);
    expect(warn({ packages: [{ price_date: '2020-01-01' }], is_manual_price: true })).toEqual([]);
  });
});

describe('行の原価', () => {
  it('設計書の例: 塗料代と残り', () => {
    const result = calcRowCost(row({ cost: cost({ steps: [step({ usage_rate: 0.2 })] }) }));
    expect(result).toMatchObject({ status: COST_STATUS.OK, paint: 40000, cost: 40000, remaining: 170000 });
    expect(materialRate(result)).toBeCloseTo(0.19, 2);
    expect(laborBudget(result.remaining, { hourlyWage: 4000, ninkuPrice: null }, '2026-12-26').hours).toBeCloseTo(42.5);
    expect(laborBudget(result.remaining, { hourlyWage: 4000, ninkuPrice: null }, '2026-12-26').ninku).toBeCloseTo(5.67, 2);
  });
  it('見積の 1 人工あたりの単価があれば、工事の人工費用ではなくそちらを使う', () => {
    const labor = laborBudget(170000, { hourlyWage: 5000, ninkuPrice: 20000 }, '2026-12-26');
    expect(labor.ninku).toBeCloseTo(8.5);
    expect(labor.hours).toBeCloseTo(63.75); // 1 日 7.5 時間
    for (const rate of [null, {}, { hourlyWage: null, ninkuPrice: null }, { hourlyWage: 0 }]) expect(laborBudget(1000, rate, '2026-12-26')).toBeNull();
  });
  it('その他の費用は、㎡あたりと一式、材料と外注を分ける', () => {
    const other = [{ name: '足場', kind: '外注', method: '㎡あたり', amount: 800 }, { name: '金物', kind: '材料', method: '一式', amount: 5000.9 }];
    const result = calcRowCost(row({ cost: cost({ other_costs: other }) }));
    expect(result).toMatchObject({ outsource: 80000, material: 5000, cost: 85000, remaining: 125000 });
    expect(materialRate(result)).toBeCloseTo(5000 / 210000);
  });
  it('㎡でない行は、塗る面積を入れるまで計算しない。入れた面積は数量より優先する', () => {
    const c = cost({ steps: [step()] });
    expect(calcRowCost(row({ unit: 'm', cost: c }))).toMatchObject({ status: COST_STATUS.INCOMPLETE, missing: ['塗る面積'] });
    expect(calcRowCost(row({ unit: 'm', cost: { ...c, paint_area: 10 } })).paint).toBe(3000);
    expect(areaOf(row({ cost: { paint_area: 80 } }))).toBe(80);
    expect(calcRowCost(row({ unit: '式', cost: cost({ other_costs: [{ kind: '外注', method: '一式', amount: 100 }] }) })).cost).toBe(100);
    expect(['㎡', 'm2', 'm²', ' M2 ', 'm', '式', null].map(isAreaUnit)).toEqual([true, true, true, true, false, false, false]);
  });
  it('未設定・費用なし・値引き', () => {
    expect(calcRowCost(row()).status).toBe(COST_STATUS.UNSET);
    expect(calcRowCost(row({ cost: cost({ paint_area: 5 }) })).status).toBe(COST_STATUS.UNSET);
    expect(calcRowCost(row({ cost: cost({ is_no_cost: true }) }))).toMatchObject({ status: COST_STATUS.OK, remaining: 210000 });
    expect(calcRowCost(row({ amount: -5000 }))).toMatchObject({ status: COST_STATUS.OK, remaining: -5000 });
    expect(materialRate({ amount: 0, paint: 100, material: 0 })).toBeNull();
    expect(calcRowCost(row({ amount: 100, cost: cost({ steps: [step()] }) })).remaining).toBe(-29900);
  });
});

describe('搬入数での塗料代', () => {
  const can = (size, latest, over = {}) => step({ usage_rate: 0.14, coat_count: 1, unit_price: latest / size, packages: [{ kind: '塗料', size_value: size, size_unit: 'kg', price: latest }], ...over });
  it('使う 28kg 分ではなく、搬入する 2 缶分の金額にする', () => {
    const result = calcRowCost(row({ quantity: 200, cost: cost({ steps: [can(16, 15000)] }) }));
    expect(result).toMatchObject({ paint: 30000, paintUsed: 26250, cost: 30000, remaining: 180000, perArea: 150 });
    expect(result.materials).toMatchObject([{ cans: 1.75, carry: 2, counter: '缶', can_price: 15000 }]);
    // 1kg の単価が割り切れなくても、1 缶の値段の倍数になる
    for (const [size, latest] of [[15, 10000], [14.4, 9999], [2.7, 7001]]) {
      const [m] = paintMaterials([{ step: can(size, latest), area: 333 }]);
      expect(m.cost).toBe(latest * m.carry);
    }
  });
  it('塗料と硬化剤は 1 組の値段、手で入れた単価は使う量のまま', () => {
    const pair = can(16, 20000, { packages: [{ kind: '塗料', size_value: 14.4, size_unit: 'kg' }, { kind: '硬化剤', size_value: 1.6, size_unit: 'kg' }] });
    expect(paintMaterials([{ step: pair, area: 10 }])).toMatchObject([{ counter: '組', carry: 1, cost: 20000 }]);
    expect(paintMaterials([{ step: can(16, 16000, { packages: [], is_manual_price: true }), area: 10 }])).toMatchObject([{ carry: null, cost: 1400 }]);
  });
  it('同じ製品・同じ容量は、工程や行をまたいで合わせてから切り上げる', () => {
    const twice = calcRowCost(row({ cost: cost({ steps: [can(16, 16000), can(16, 16000)] }) })); // 14kg が 2 工程 = 28kg
    expect(twice).toMatchObject({ paint: 32000, paintSeparate: 32000 });
    const small = (uid, over) => row({ _uid: uid, quantity: 20, amount: 50000, cost: cost({ steps: [can(16, 16000)] }), ...over }); // 1 行 2.8kg
    const total = summarizeCosts([{ id: 'top' }], [small('a'), small('b'), small('c')]);
    expect(total).toMatchObject({ paint: 16000, paintSeparate: 48000, cost: 16000, remaining: 134000 });
    expect(total.materials).toHaveLength(1);
    expect(paintMaterials([{ step: can(16, 16000), area: 20 }, { step: can(4, 8000), area: 20 }, { step: can(16, 1, { product_id: 11 }), area: 20 }])).toHaveLength(3);
  });
  it('単価の違う行が混ざれば平均の単価。内訳のシートは数量の回数だけ数える', () => {
    const mixed = paintMaterials([{ step: can(14, 14000), area: 100 }, { step: can(14, 28000), area: 100 }]);
    expect(mixed).toMatchObject([{ carry: 2, cost: 42000 }]);
    expect(paintMaterials([{ step: can(14, 14000), area: 100, weight: 2 }])).toMatchObject([{ carry: 2, cost: 28000 }]);
  });
  it('単価が混ざっても、別々に買う金額より高くしない', () => {
    // 14kg（28,000 円の缶を 1 つ）と 1.4kg（14,000 円の缶を 1 つ）
    expect(paintMaterials([{ step: can(14, 28000), area: 100 }, { step: can(14, 14000), area: 10 }])).toMatchObject([{ carry: 2, cost: 42000 }]);
  });
  it('減額した内訳は、塗料代もマイナスにする。元の分と混ざれば差し引いてから数える', () => {
    const sheets = [{ id: 'top' }, { id: 'sub' }];
    const link = (uid, quantity) => row({ _uid: uid, quantity, amount: 100000 * quantity, linked_sheet_id: 'sub' });
    const sub = row({ _uid: 's', sheet_id: 'sub', amount: 100000, cost: cost({ steps: [can(14, 14000)] }) });
    expect(summarizeCosts(sheets, [link('a', -1), sub])).toMatchObject({ amount: -100000, paint: -14000, remaining: -86000, materials: [{ carry: -1 }] });
    expect(summarizeCosts(sheets, [link('a', 3), link('b', -1), sub])).toMatchObject({ amount: 200000, paint: 28000 });
    expect(summarizeCosts(sheets, [link('a', 1), link('b', -1), sub])).toMatchObject({ amount: 0, paint: 0, materials: [] });
    const minus = paintMaterials([{ step: can(14, 14000), area: 100, weight: 3 }, { step: can(14, 28000), area: 100, weight: -1 }]);
    expect(minus).toMatchObject([{ carry: 2 }]);
    expect(minus[0].cost).toBeGreaterThan(0);
  });
  describe('小さい行が多い見積', () => {
    const options = buildPriceOptions([price('塗料', 15, 9000, { line_count: 9 }), price('塗料', 4, 8000)]);
    const product = { id: 10, name: '上塗A', usageRates: [{ rate_min: 0.15, rate_max: null, unit: 'kg/㎡', coats: '1回あたり' }] };
    const auto = (uid, area, amount = 4000, over = {}) => row({ _uid: uid, quantity: area, amount, cost: cost({ steps: [{ ...stepFromProduct(product, options, 1, area), ...over }] }) });
    const sum = (rows) => summarizeCosts([{ id: 'top' }], rows);
    const small = Array.from({ length: 10 }, (_, i) => auto(`s${i}`, 6)); // 1 行 0.9kg

    it('自動で選んだ小缶は、合わせた量に合う大缶にまとめる', () => {
      expect(small[0].cost.steps[0].packages[0].size_value).toBe(4);
      const total = sum(small);
      expect(total).toMatchObject({ paint: 9000, materials: [{ size: 15, carry: 1 }] });
      // 行には量で分け、足すと全体に合う。行だけなら 8,000 円で赤字に見えていた
      const shared = small.map((r) => calcSharedRowCost(r, total));
      expect(shared[0]).toMatchObject({ paint: 900, paintAlone: 8000, remaining: 3100 });
      expect(shared.reduce((n, r) => n + r.paint, 0)).toBe(9000);
    });
    it('自分で選んだ容量・候補の写しがない工程は、まとめない', () => {
      const chosen = small.map((r) => ({ ...r, cost: cost({ steps: [withPriceOption(r.cost.steps[0], options[1])] }) }));
      expect(sum(chosen)).toMatchObject({ paint: 24000, materials: [{ size: 4, carry: 3 }] });
      expect(sum(small.map((r) => auto(r._uid, 6, 4000, { auto_options: undefined }))).paint).toBe(24000);
    });
    it('まとめると高くなるなら、行ごとの容量のままにする', () => {
      const total = sum([auto('a', 100, 100000), auto('b', 7)]); // 15kg と 1.05kg
      expect(total).toMatchObject({ paint: 17000 });
      expect(total.materials.map((m) => [m.size, m.carry])).toEqual([[15, 1], [4, 1]]);
    });
    it('大きい行と同じ塗料を使う小さい行は、少しだけ負担する。別に買うより多くは持たない', () => {
      const rows = [auto('big', 900, 900000), auto('tiny', 2)]; // 135kg と 0.3kg。まとめると 10 缶、別々なら 9 缶と小缶 1 つ
      const total = sum(rows);
      const shared = rows.map((r) => calcSharedRowCost(r, total));
      expect(total.paint).toBe(89000);
      expect(shared.map((r) => r.paint)).toEqual([81000, 8000]); // この 1 缶は小さい行のために買う
      const roomy = [auto('big', 880, 900000), auto('tiny', 2)]; // 132kg なら 9 缶の余りで足りる
      const roomyTotal = sum(roomy);
      expect(roomyTotal.paint).toBe(81000);
      expect(calcSharedRowCost(roomy[1], roomyTotal)).toMatchObject({ paint: 183, remaining: 3817 });
    });
    it('ほかの行がなければ、行だけの計算と同じ。保存する候補の写しは自動の工程だけに残す', () => {
      const alone = auto('a', 6);
      expect(calcSharedRowCost(alone, sum([alone]))).toEqual(calcRowCost(alone));
      expect(toCostPayload(alone).steps[0].auto_options).toHaveLength(2);
      expect(toCostPayload({ ...alone, cost: cost({ steps: [withPriceOption(alone.cost.steps[0], options[0])] }) }).steps[0]).not.toHaveProperty('auto_options');
    });
    it('最新の単価にすると、まだ選んでいない容量の候補も新しくする', () => {
      const latest = new Map([[10, buildPriceOptions([price('塗料', 15, 12000, { line_count: 9 }), price('塗料', 4, 8000)])]]);
      expect(sum(small).paint).toBe(9000); // 押すまでは変わらない
      const result = refreshPrices(small, null, latest);
      expect(result.changedSteps).toBe(10);
      expect(sum(result.items).paint).toBe(12000);
      expect(refreshPrices(result.items, null, latest).items).toBe(result.items);
    });
  });
});

describe('見積全体', () => {
  const none = cost({ is_no_cost: true });
  it('原価のある行・費用なし・値引きを足し、未設定と計算できない行は数だけ出す', () => {
    const rows = [
      { _uid: 'c', sheet_id: 'top', item_type: 'category', name: 'A' },
      row({ cost: cost({ steps: [step()] }) }), row({ _uid: 'r2', amount: 50000, cost: none }), row({ _uid: 'r3', amount: -10000 }),
      row({ _uid: 'r4', amount: 70000 }), row({ _uid: 'r5', amount: 70000, cost: cost({ steps: [step({ unit_price: null })] }) }),
      row({ _uid: 'r6', name: '', amount: '' }), { _uid: 'm', sheet_id: 'top', item_type: 'comment', name: 'メモ' },
    ];
    expect(summarizeCosts([{ id: 'top' }], rows)).toMatchObject({
      amount: 250000, paint: 30000, material: 0, outsource: 0, cost: 30000, remaining: 220000,
      targetRows: 5, countedRows: 3, incompleteRows: 1, outsideRows: 0,
    });
  });
  it('内訳のシートは、リンクした行の数量だけ合計に入れ、リンク行は二重に数えない', () => {
    const sheets = [{ id: 'top' }, { id: 'sub' }, { id: 'loose' }];
    const items = [
      row({ _uid: 'link', name: '橋', quantity: 2, unit: '基', unit_price: '', amount: '', linked_sheet_id: 'sub' }),
      { _uid: 'cat', id: 5, sheet_id: 'sub', item_type: 'category', name: 'A' },
      row({ _uid: 's1', sheet_id: 'sub', amount: 1000, cost: none }), row({ _uid: 'l1', sheet_id: 'loose', amount: 999, cost: none }),
    ];
    const { resolvedItems, sheetTotals } = computeEstimateCalc(sheets, items);
    const total = summarizeCosts(sheets, resolvedItems);
    expect(total).toMatchObject({ amount: 2000, targetRows: 1, outsideRows: 1 });
    expect(total.amount).toBe(sheetTotals.get('top'));
  });
  it('総括表（工種の小計のリンク）も 1 回だけ。循環していても止まらない', () => {
    const sheets = [{ id: 'top' }, { id: 'd' }];
    const items = [
      row({ _uid: 'sum', linked_category_item_id: 'cat' }), { _uid: 'cat', sheet_id: 'd', item_type: 'category' }, row({ _uid: 'd1', sheet_id: 'd' }),
    ];
    expect(contributionWeights(sheets, items).get('d1')).toBe(1);
    const loop = [row({ _uid: 'x', quantity: 1, linked_sheet_id: 'd' }), row({ _uid: 'y', sheet_id: 'd', linked_sheet_id: 'd' })];
    expect(contributionWeights(sheets, loop).get('y')).toBe(1);
  });
});

describe('塗装仕様', () => {
  const product = {
    id: 10, name: '上塗A', process_role: { id: 5, name: '上塗' },
    usageRates: [{ rate_min: 0.12, rate_max: 0.15, unit: 'kg/㎡', coats: '1回あたり' }, { rate_min: 0.3, rate_max: null, unit: 'kg/㎡', coats: '合計(2回)' }],
  };
  const options = groupPriceOptions([price('セット', 10, 12345)]);
  const products = new Map([[10, product]]);
  it('製品から工程を作り、単価は丸めない', () => {
    expect(stepFromProduct(product, options.get(10), 2)).toMatchObject({
      process_role_id: 5, product_name: '上塗A', usage_rate: 0.15, coat_count: 2, unit_price: 1234.5,
      packages: [{ kind: 'セット', size_value: 10, size_unit: 'kg', price: 12345, price_date: '2026-12-01' }],
    });
    expect(stepFromProduct({ id: 1, name: 'x' })).toMatchObject({ usage_rate: null, unit_price: null, packages: [] });
  });
  it('仕様に保存した使用量を優先し、資料の値と同じなら幅や回数も引き継ぐ', () => {
    const system = { steps: [{ product_id: 10, process_role_id: 5, coat_count: 2, usage_rate: 0.3, usage_unit: 'kg/㎡', usage_basis: '合計' }] };
    expect(stepsFromSystem(system, products, options)[0]).toMatchObject({ usage_rate: 0.3, coats: '合計(2回)', is_manual_usage: false, unit_price: 1234.5 });
    system.steps[0].usage_rate = 0.4;
    expect(stepsFromSystem(system, products, options)[0]).toMatchObject({ usage_rate: 0.4, coats: null, is_manual_usage: true });
    system.steps[0].usage_rate = null;
    expect(stepsFromSystem(system, products, options)[0]).toMatchObject({ usage_rate: 0.15, usage_basis: '1回あたり' });
    expect(stepsFromSystem({ steps: [{ product_id: 99, product: { name: '廃番' } }] }, products, options)[0]).toMatchObject({ product_name: '廃番', unit_price: null });
  });
  it('仕様には単価を入れない。同じ製品・回数の仕様を見つける', () => {
    const steps = [stepFromProduct(product, options.get(10), 2)];
    expect(systemStepsOf(steps)).toEqual([{ process_role_id: 5, product_id: 10, coat_count: 2, usage_rate: 0.15, usage_unit: 'kg/㎡', usage_basis: '1回あたり' }]);
    const systems = [{ id: 1, steps: [{ product_id: 10, coat_count: 1 }] }, { id: 2, steps: [{ product_id: 10, coat_count: 2 }] }];
    expect(findSameSystem(steps, systems)?.id).toBe(2);
    expect(findSameSystem([...steps, ...steps], systems)).toBeUndefined();
  });
});

describe('最新の単価に更新', () => {
  const old = groupPriceOptions([price('セット', 10, 10000)]).get(10)[0];
  const items = [
    row({ cost: cost({ steps: [withPriceOption(step(), old), step({ unit_price: 5, is_manual_price: true })] }) }),
    row({ _uid: 'r2', cost: cost({ steps: [withPriceOption(step(), old)] }) }), row({ _uid: 'r3' }),
  ];
  const latest = groupPriceOptions([price('セット', 10, 12000), price('セット', 25, 100, { line_count: 9 })]);
  it('同じ容量の単価だけを変え、手で入れた単価は変えない', () => {
    const result = refreshPrices(items, null, latest);
    expect(result).toMatchObject({ changedSteps: 2 });
    const costOf = (list) => list.reduce((sum, r) => sum + calcRowCost(r).cost, 0);
    expect([costOf(items), costOf(result.items)]).toEqual([60150, 72150]);
    expect(result.items[0].cost.steps.map((s) => s.unit_price)).toEqual([1200, 5]);
    expect(currentPriceOption(result.items[1].cost.steps[0], latest.get(10)).key).toBe('セット:10kg');
    expect(refreshPrices(items, new Set(['r2']), latest)).toMatchObject({ changedSteps: 1 });
  });
  it('変わらない・候補がないときは同じ配列を返す', () => {
    expect(refreshPrices(items, null, groupPriceOptions([price('セット', 10, 10000)])).items).toBe(items);
    expect(refreshPrices(items, null, new Map()).items).toBe(items);
  });
});

describe('保存', () => {
  it('原価のない行・工種・コメントは null、入力途中の値は保存できる形にする', () => {
    expect(toCostPayload(row())).toBeNull();
    expect(toCostPayload(row({ cost: cost({ paint_area: 3 }) }))).toBeNull();
    expect(toCostPayload(row({ category_symbol: '__comment__', cost: cost({ is_no_cost: true }) }))).toBeNull();
    expect(toCostPayload({ item_type: 'category', cost: cost({ is_no_cost: true }) })).toBeNull();
    const saved = toCostPayload(row({ cost: cost({ steps: [step({ usage_rate: 0, unit_price: '' })], other_costs: [{ kind: '材料', method: '一式', amount: '' }] }) }));
    expect([saved.steps[0].usage_rate, saved.steps[0].unit_price, saved.other_costs[0].amount]).toEqual([null, null, null]);
    expect(toCostPayload(row({ cost: { ...cost({ steps: [step()], coating_system_id: 3 }), is_no_cost: true } })))
      .toEqual({ ...emptyCost(), is_no_cost: true });
  });
  it('DB の行を画面の形に戻す', () => {
    expect(costFromDb(null)).toBeUndefined();
    expect(costFromDb({ estimate_item_id: 1, coating_system_id: null, coating_system_name: null, paint_area: '12.5', steps: [], other_costs: [], is_no_cost: true }))
      .toEqual({ ...emptyCost(), paint_area: 12.5, is_no_cost: true });
    expect([toCostNumber(''), toCostNumber('-1'), toCostNumber('1.5'), toCostNumber('x'), toCostNumber(0)]).toEqual([null, null, 1.5, null, 0]);
  });
});
