export const getApproverStampName = (estimate, approver = estimate.approver) => {
  if (!estimate.approved_by || !estimate.approved_at) return '';
  const approvedBy = String(estimate.approved_by).trim();
  // Some approval records store the name itself; preserve that approval snapshot.
  if (!/^\d+$/.test(approvedBy)) return approvedBy.split(/[\s　]+/)[0];
  if (!approver || String(approver.id) !== approvedBy) return '';
  return String(approver.name || '').trim().split(/[\s　]+/)[0];
};

/** 担当者・上長の丸印（直径 32pt・枠 1pt）の文字が円内に入る最大の大きさ */
const PERSONAL_STAMP_MAX_FONT_PT = 12;
const PERSONAL_STAMP_TEXT_RADIUS_PT = 14; // 内径 30pt の半分から少し余白を取る

/**
 * 丸印の名字を縦 1 列で円内に収める文字の大きさ（pt）を返す。
 * 文字の列（幅 f・高さ n×f）の角が半径に入るように f を決める。0.5pt 刻みで切り下げる。
 */
export const getPersonalStampFontSize = (name) => {
  const n = Array.from(String(name || '')).length;
  if (n === 0) return PERSONAL_STAMP_MAX_FONT_PT;
  const fit = PERSONAL_STAMP_TEXT_RADIUS_PT / Math.hypot(n / 2, 0.5);
  return Math.min(PERSONAL_STAMP_MAX_FONT_PT, Math.floor(fit * 2) / 2);
};
