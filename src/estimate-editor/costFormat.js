// 材料原価の表示用の書式
export const yen = (n) => `${n < 0 ? '▲' : ''}¥${Math.abs(Math.trunc(n)).toLocaleString('ja-JP')}`;
export const yenPer = (n) => `¥${Number(n).toLocaleString('ja-JP', { maximumFractionDigits: 1 })}`;
