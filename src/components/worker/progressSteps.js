/** 職長が選ぶ進捗の段階。間の値は PROGRESS_STEP ずつの微調整で入れる（docs/roadmap.md P2-4 / F-6） */
export const PROGRESS_STAGES = [
    { value: 0, label: '未着手' },
    { value: 25, label: '少し' },
    { value: 50, label: '半分' },
    { value: 75, label: 'もう少し' },
    { value: 100, label: '完了' },
];

export const PROGRESS_STEP = 5;

/** 保存値を 0〜100 の数にする。未入力や数でないものは 0 */
export const normalizeProgress = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
};

/**
 * 微調整後の値。5 の倍数でない値（42 など）からは、押した向きの次の 5 の倍数へ移る。
 * @param {number|null|undefined} value 今の値
 * @param {1|-1} direction 1 = 増やす、-1 = 減らす
 */
export const nudgeProgress = (value, direction) => {
    const units = normalizeProgress(value) / PROGRESS_STEP;
    const next = direction > 0 ? Math.floor(units) + 1 : Math.ceil(units) - 1;
    return normalizeProgress(next * PROGRESS_STEP);
};
