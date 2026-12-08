// ============================================================
// 円未満の端数処理（見積の金額）
// ------------------------------------------------------------
// 数量×単価は浮動小数で計算するため、1.1 × 100 = 110.00000000000001、
// 0.29 × 100 = 28.999999999999996 のような誤差が出る。そのまま Math.floor すると
// 1 円ずれるので、誤差の幅だけ足してから切り捨てる。
// ============================================================

// 誤差の吸収幅（金額の大きさに比例させる。10 億円でも 0.001 円未満）
const epsilonOf = (n) => Math.abs(n) * 1e-12 + 1e-9;

/**
 * 明細の金額を円単位に切り捨てる（社内規定: 円未満切り捨て）。
 * マイナス（値引き）は 0 に近い側へ切り捨てる（-166.5 → -166）。
 * 数値にできない値は 0。
 */
export const truncateYen = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const abs = Math.floor(Math.abs(n) + epsilonOf(n));
  return abs === 0 ? 0 : (n < 0 ? -abs : abs);
};

/**
 * 消費税・NET（純工事費）の切り捨て。DB（save_estimate_v3 の floor）と同じく、
 * 小さい側へ切り捨てる（マイナスは -0.5 → -1）。
 */
export const floorYen = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const result = Math.floor(n + epsilonOf(n));
  return result === 0 ? 0 : result;
};
