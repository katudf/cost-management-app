// ============================================================
// 法定福利費・安全費（見積トップシート末尾の自動計算行）
// ------------------------------------------------------------
// 設定の正本は system_settings.est_fixed_fee_defaults（見積書管理 › 設定タブ）。
// 見積を新しく作るとき、その時点の設定を estimates.fixed_fee_config に写す。
// 以後その見積はこの写しで計算する（設定タブを変えても過去の見積の金額は変わらない）。
// fixed_fee_config が null の見積（この機能より前の見積・Excel取込）は自動計算しない。
//
// 計算式（工事費 = トップシートの明細行 ITEM の合計。この2行は含めない）:
//   安全費     = floorYen(工事費 × 安全費率)                       … 経費率計上方式
//   法定福利費 = Σ 保険ごとの金額
//                自動: floorYen(工事費 × 労務費率 × 料率)          … 保険ごとに切り捨て
//                手動: 見積で入力した金額
//   税抜合計   = 工事費 + 安全費 + 法定福利費
// 率はすべて % で持つ（45 = 45%）。
// ============================================================
import { ITEM_TYPE } from './constants';
import { floorYen } from './yenRounding';

/** 設定タブの法定福利費の表の行数（固定） */
export const WELFARE_ROW_COUNT = 7;

export const FIXED_FEE_MODE = {
  AUTO: 'auto',
  MANUAL: 'manual',
};

// 保存する FIXED 行の見分け（estimate_items.category_symbol に入れる）。
// この機能より前に作られた FIXED 行（金額なし）はセンチネルを持たない。
export const FIXED_FEE_SENTINEL = {
  SAFETY: '__safety__',
  WELFARE: '__welfare__',
};

/** 設定の初期値（2026-12 時点の目安） */
export const DEFAULT_FIXED_FEE_SETTINGS = Object.freeze({
  labor_rate: 45,
  safety_rate: 1.5,
  safety_name: '安全費',
  welfare_name: '法定福利費',
  welfare_rows: [
    { name: '雇用保険料', rate: 0.9, mode: FIXED_FEE_MODE.AUTO },
    { name: '健康保険料', rate: 4.98, mode: FIXED_FEE_MODE.AUTO },
    { name: '介護保険料', rate: 0.42, mode: FIXED_FEE_MODE.AUTO },
    { name: '厚生年金保険料', rate: 9.091, mode: FIXED_FEE_MODE.AUTO },
    { name: '子ども・子育て拠出金', rate: 0.2, mode: FIXED_FEE_MODE.AUTO },
  ],
});

const toRate = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

const toAmountOrNull = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
};

/**
 * 保存値（DB の JSONB。欠けた項目・古い形もありうる）を計算できる形にそろえる。
 * 法定福利費の行は常に WELFARE_ROW_COUNT 行（空行で埋める）。
 * null / undefined は null のまま返す（= 自動計算しない見積）。
 */
export const normalizeFixedFeeConfig = (raw) => {
  if (raw == null || typeof raw !== 'object') return null;
  const rows = Array.isArray(raw.welfare_rows) ? raw.welfare_rows : [];
  const welfare_rows = Array.from({ length: WELFARE_ROW_COUNT }, (_, i) => {
    const r = rows[i] || {};
    return {
      name: typeof r.name === 'string' ? r.name : '',
      rate: r.rate === '' || r.rate == null ? '' : toRate(r.rate),
      mode: r.mode === FIXED_FEE_MODE.MANUAL ? FIXED_FEE_MODE.MANUAL : FIXED_FEE_MODE.AUTO,
      amount: toAmountOrNull(r.amount),
    };
  });
  const name = (v, fallback) => (typeof v === 'string' && v.trim() !== '' ? v : fallback);
  return {
    labor_rate: raw.labor_rate === '' ? '' : toRate(raw.labor_rate ?? DEFAULT_FIXED_FEE_SETTINGS.labor_rate),
    safety_rate: raw.safety_rate === '' ? '' : toRate(raw.safety_rate ?? DEFAULT_FIXED_FEE_SETTINGS.safety_rate),
    safety_name: name(raw.safety_name, DEFAULT_FIXED_FEE_SETTINGS.safety_name),
    welfare_name: name(raw.welfare_name, DEFAULT_FIXED_FEE_SETTINGS.welfare_name),
    welfare_rows,
  };
};

/** system_settings の保存値から設定タブの値を作る（未設定なら初期値） */
export const fixedFeeSettingsFromDb = (raw) =>
  normalizeFixedFeeConfig(raw ?? DEFAULT_FIXED_FEE_SETTINGS);

/**
 * 設定タブの値を見積の写しにする（新規作成・「現在の設定で計算し直す」）。
 * 手動の行の金額は見積ごとに入れるので空にする。
 */
export const snapshotFromSettings = (settings) => {
  const s = normalizeFixedFeeConfig(settings ?? DEFAULT_FIXED_FEE_SETTINGS);
  return { ...s, welfare_rows: s.welfare_rows.map(r => ({ ...r, amount: null })) };
};

/** DB へ保存する形（入力途中の '' を数値にそろえる） */
export const serializeFixedFeeConfig = (config) => {
  const c = normalizeFixedFeeConfig(config);
  if (!c) return null;
  return {
    labor_rate: toRate(c.labor_rate),
    safety_rate: toRate(c.safety_rate),
    safety_name: c.safety_name,
    welfare_name: c.welfare_name,
    welfare_rows: c.welfare_rows.map(r => ({
      name: r.name.trim(),
      rate: toRate(r.rate),
      mode: r.mode,
      amount: r.mode === FIXED_FEE_MODE.MANUAL ? r.amount : null,
    })),
  };
};

/**
 * 工事費から安全費・法定福利費を計算する。
 * @param {number} baseAmount 工事費（トップシートの ITEM 行の合計）
 * @param {object} config     fixed_fee_config
 * @returns {{ safety, welfare, welfareBreakdown, total, rows }}
 *   rows: 紙面・PDF に出す行 [{ key, name, amount }]（安全費 → 法定福利費の順）
 */
export const calcFixedFees = (baseAmount, config) => {
  const c = normalizeFixedFeeConfig(config);
  if (!c) return { safety: 0, welfare: 0, welfareBreakdown: [], total: 0, rows: [] };
  const base = Number(baseAmount) || 0;
  const safety = floorYen(base * toRate(c.safety_rate) / 100);
  const laborRate = toRate(c.labor_rate);
  const welfareBreakdown = c.welfare_rows
    .map((r, index) => ({ ...r, index }))
    .filter(r => r.name.trim() !== '')
    .map(r => ({
      index: r.index,
      name: r.name,
      rate: toRate(r.rate),
      mode: r.mode,
      amount: r.mode === FIXED_FEE_MODE.MANUAL
        ? (r.amount ?? 0)
        : floorYen(base * laborRate * toRate(r.rate) / 10000),
    }));
  const welfare = welfareBreakdown.reduce((s, r) => s + r.amount, 0);
  return {
    safety,
    welfare,
    welfareBreakdown,
    total: safety + welfare,
    rows: [
      { key: FIXED_FEE_SENTINEL.SAFETY, name: c.safety_name, amount: safety },
      { key: FIXED_FEE_SENTINEL.WELFARE, name: c.welfare_name, amount: welfare },
    ],
  };
};

/** その見積で自動計算の行を出すか */
export const hasActiveFixedFees = (source) =>
  !!source && source.fixed_fee_config != null && source.show_fixed_fees !== false;

/** 自動計算の見積では、保存済みの FIXED 行は計算し直すので明細から外す */
export const stripFixedRows = (items, source) =>
  source?.fixed_fee_config != null
    ? (items || []).filter(it => it.item_type !== ITEM_TYPE.FIXED)
    : (items || []);

/**
 * 保存用の FIXED 行（トップシート末尾に置く）。
 * 金額は calcFixedFees の結果。DB の保存関数は ITEM＋FIXED の合計で税込合計を確かめる。
 */
export const buildFixedFeeItems = (topSheetId, fees) =>
  (fees?.rows || []).map(r => ({
    sheet_id: topSheetId,
    item_type: ITEM_TYPE.FIXED,
    category_symbol: r.key,
    name: r.name,
    spec: null,
    quantity: 1,
    unit: '式',
    unit_price: r.amount,
    amount: r.amount,
    note: null,
    linked_sheet_id: null,
    linked_category_item_id: null,
  }));

/** 手入力の「法定福利費」「安全費」の行（自動計算をオンにしたとき二重計上になる） */
const DUPLICATE_NAME_RE = /^(法定福利費|安全費|安全衛生経費)$/;
export const findManualFeeRows = (topItems) =>
  (topItems || []).filter(it =>
    it.item_type === ITEM_TYPE.ITEM && DUPLICATE_NAME_RE.test(String(it.name ?? '').replace(/\s/g, '')));
