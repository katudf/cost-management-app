import { describe, it, expect } from 'vitest';
import {
  calcFixedFees, normalizeFixedFeeConfig, snapshotFromSettings, serializeFixedFeeConfig,
  stripFixedRows, buildFixedFeeItems, findManualFeeRows, hasActiveFixedFees,
  DEFAULT_FIXED_FEE_SETTINGS, FIXED_FEE_MODE, FIXED_FEE_SENTINEL, WELFARE_ROW_COUNT,
} from './fixedFees';
import { calcTopSheetTotals } from '../supabaseEstimates';
import { ITEM_TYPE } from './constants';

const item = (amount, extra = {}) => ({ item_type: ITEM_TYPE.ITEM, name: '塗装', amount, ...extra });

describe('calcFixedFees', () => {
  it('初期値の料率で 100 万円の工事費を計算する（保険ごとに切り捨て）', () => {
    const fees = calcFixedFees(1_000_000, DEFAULT_FIXED_FEE_SETTINGS);
    // 安全費 1,000,000 × 1.5% = 15,000
    expect(fees.safety).toBe(15000);
    // 労務費 450,000 × 0.9% = 4,050 / ×4.98% = 22,410 / ×0.42% = 1,890 / ×9.091% = 40,909.5→40,909 / ×0.2% = 900
    expect(fees.welfareBreakdown.map(r => r.amount)).toEqual([4050, 22410, 1890, 40909, 900]);
    expect(fees.welfare).toBe(70159);
    expect(fees.total).toBe(85159);
    expect(fees.rows).toEqual([
      { key: FIXED_FEE_SENTINEL.SAFETY, name: '安全費', amount: 15000 },
      { key: FIXED_FEE_SENTINEL.WELFARE, name: '法定福利費', amount: 70159 },
    ]);
  });

  it('手動の行は入力した金額を使い、名前が空の行は使わない', () => {
    const config = normalizeFixedFeeConfig({
      labor_rate: 50, safety_rate: 0,
      welfare_rows: [
        { name: '雇用保険料', rate: 1, mode: FIXED_FEE_MODE.AUTO },
        { name: '協力業者分', rate: 5, mode: FIXED_FEE_MODE.MANUAL, amount: 12345 },
        { name: '', rate: 9, mode: FIXED_FEE_MODE.AUTO },
      ],
    });
    const fees = calcFixedFees(200_000, config);
    expect(fees.welfareBreakdown).toEqual([
      { index: 0, name: '雇用保険料', rate: 1, mode: 'auto', amount: 1000 },
      { index: 1, name: '協力業者分', rate: 5, mode: 'manual', amount: 12345 },
    ]);
    expect(fees.safety).toBe(0);
    expect(fees.total).toBe(13345);
  });

  it('手動で金額が空なら 0、工事費がマイナスでも計算は壊れない', () => {
    const config = normalizeFixedFeeConfig({ labor_rate: 50, safety_rate: 1, welfare_rows: [{ name: 'A', mode: 'manual' }] });
    expect(calcFixedFees(0, config).total).toBe(0);
    expect(calcFixedFees(-1000, config).safety).toBe(-10);
  });

  it('入力途中の文字列の率でも計算できる', () => {
    const config = { ...normalizeFixedFeeConfig(DEFAULT_FIXED_FEE_SETTINGS), safety_rate: '2', labor_rate: '' };
    const fees = calcFixedFees(100_000, config);
    expect(fees.safety).toBe(2000);
    expect(fees.welfare).toBe(0);
  });
});

describe('設定の写しと保存形', () => {
  it('行はいつも 7 行で、写しは手動の金額を空にする', () => {
    const snap = snapshotFromSettings({
      ...DEFAULT_FIXED_FEE_SETTINGS,
      welfare_rows: [{ name: 'X', rate: 1, mode: 'manual', amount: 500 }],
    });
    expect(snap.welfare_rows).toHaveLength(WELFARE_ROW_COUNT);
    expect(snap.welfare_rows[0].amount).toBeNull();
  });

  it('未設定（null）の system_settings は初期値になる', () => {
    expect(snapshotFromSettings(null).labor_rate).toBe(45);
    expect(snapshotFromSettings(undefined).welfare_rows[3].name).toBe('厚生年金保険料');
  });

  it('保存形は数値にそろえ、自動の行の金額は持たない', () => {
    const out = serializeFixedFeeConfig({
      ...normalizeFixedFeeConfig(DEFAULT_FIXED_FEE_SETTINGS),
      labor_rate: '40',
      welfare_rows: [
        { name: ' 雇用保険料 ', rate: '0.9', mode: 'auto', amount: 99 },
        { name: '手', rate: '', mode: 'manual', amount: '1200.7' },
      ],
    });
    expect(out.labor_rate).toBe(40);
    expect(out.welfare_rows[0]).toEqual({ name: '雇用保険料', rate: 0.9, mode: 'auto', amount: null });
    expect(out.welfare_rows[1]).toEqual({ name: '手', rate: 0, mode: 'manual', amount: 1200 });
    expect(serializeFixedFeeConfig(null)).toBeNull();
  });
});

describe('見積との結びつき', () => {
  const config = snapshotFromSettings(DEFAULT_FIXED_FEE_SETTINGS);

  it('料率の写しがない見積（既存・Excel取込）は自動計算しない', () => {
    expect(hasActiveFixedFees({ fixed_fee_config: null, show_fixed_fees: true })).toBe(false);
    expect(hasActiveFixedFees({ fixed_fee_config: config, show_fixed_fees: false })).toBe(false);
    expect(hasActiveFixedFees({ fixed_fee_config: config, show_fixed_fees: true })).toBe(true);
  });

  it('自動計算の見積だけ FIXED 行を外す', () => {
    const items = [item(100), { item_type: ITEM_TYPE.FIXED, name: '安全費' }];
    expect(stripFixedRows(items, { fixed_fee_config: config })).toHaveLength(1);
    expect(stripFixedRows(items, { fixed_fee_config: null })).toHaveLength(2);
  });

  it('保存用の FIXED 行は 1 式で、金額と単価が同じ', () => {
    const rows = buildFixedFeeItems('S1', calcFixedFees(1_000_000, config));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      sheet_id: 'S1', item_type: ITEM_TYPE.FIXED, category_symbol: FIXED_FEE_SENTINEL.WELFARE,
      name: '法定福利費', quantity: 1, unit: '式', unit_price: 70159, amount: 70159,
    });
  });

  it('手入力の「法定福利費」「安全費」の行を見つける', () => {
    const found = findManualFeeRows([item(1, { name: '法定福利費' }), item(1, { name: '安全 費' }), item(1, { name: '足場' })]);
    expect(found.map(r => r.name)).toEqual(['法定福利費', '安全 費']);
  });
});

describe('calcTopSheetTotals と法定福利費・安全費', () => {
  const header = { tax_rate: 0.1, net_calc_type: 'perc', net_perc: 95 };

  it('自動計算の見積は税抜合計に足し、NET・税もその額から出す', () => {
    const source = { ...header, show_fixed_fees: true, fixed_fee_config: snapshotFromSettings(DEFAULT_FIXED_FEE_SETTINGS) };
    const t = calcTopSheetTotals([item(600_000), item(400_000)], source);
    expect(t.itemTotal).toBe(1_000_000);
    expect(t.subtotal).toBe(1_085_159);
    expect(t.tax).toBe(108_515);
    expect(t.total).toBe(1_193_674);
    expect(t.net).toBe(Math.floor(1_085_159 * 0.95));
  });

  it('保存済みの FIXED 行の金額は二重に足さない', () => {
    const source = { ...header, show_fixed_fees: true, fixed_fee_config: snapshotFromSettings(DEFAULT_FIXED_FEE_SETTINGS) };
    const saved = [item(1_000_000), ...buildFixedFeeItems('S1', calcFixedFees(1_000_000, source.fixed_fee_config))];
    expect(calcTopSheetTotals(saved, source).subtotal).toBe(1_085_159);
  });

  it('写しがない見積は今までどおり（FIXED 行は合計に入らない）', () => {
    const t = calcTopSheetTotals([item(1000), { item_type: ITEM_TYPE.FIXED, amount: null }], { ...header, show_fixed_fees: true, fixed_fee_config: null });
    expect(t.subtotal).toBe(1000);
    expect(t.fixedFees).toBeNull();
  });
});
