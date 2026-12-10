import { minutesToTime, toMinutes } from '../../utils/workTimeUtils';

/**
 * 時刻のワンタップ入力（docs/roadmap.md P1-4 / F-1）。
 * 季節の定時（getSeasonConfig）と昼休み（12:00〜13:00 の休憩）から、開始・終了の組を作る。
 *
 * - 定時: 始業〜終業
 * - 午前: 始業〜昼休みの始まり
 * - 午後: 昼休みの終わり〜終業
 * - 前の続き: その日のほかの作業の最後の終了時刻〜終業（終業より前に終わっているときだけ）
 */
const LUNCH_FALLBACK = { s: 12 * 60, e: 13 * 60 };

/** 昼休み＝休憩のうち最も長いもの（夏季・冬季とも 12:00〜13:00） */
export const lunchBreakOf = (seasonConfig) => {
    const breaks = seasonConfig?.breaks || [];
    if (breaks.length === 0) return LUNCH_FALLBACK;
    return breaks.reduce((longest, b) => ((b.e - b.s) > (longest.e - longest.s) ? b : longest));
};

/**
 * ほかの作業の時間帯から、いちばん遅い終了時刻（"HH:MM"）を返す。日をまたぐ時間帯は対象外。
 * slots: [{ start_time, end_time, is_overnight }]
 */
export const latestEndTime = (slots) => {
    let latest = null;
    for (const slot of slots || []) {
        if (!slot?.end_time || slot.is_overnight) continue;
        const end = toMinutes(slot.end_time);
        const start = toMinutes(slot.start_time);
        if (end == null || (start != null && end <= start)) continue;
        if (latest == null || end > latest) latest = end;
    }
    return latest == null ? null : minutesToTime(latest);
};

/**
 * ボタンの一覧を返す。{ key, label, start, end, hint }
 * previousEnd: 「前の続き」の開始時刻（"HH:MM"）。無ければそのボタンは出さない。
 */
export const buildTimePresets = (seasonConfig, previousEnd = null) => {
    const start = seasonConfig.scheduledStart;
    const end = seasonConfig.scheduledEnd;
    const lunch = lunchBreakOf(seasonConfig);
    const t = minutesToTime;
    const presets = [
        { key: 'full', label: '定時', start: t(start), end: t(end) },
        { key: 'am', label: '午前', start: t(start), end: t(lunch.s) },
        { key: 'pm', label: '午後', start: t(lunch.e), end: t(end) },
    ];
    const prev = toMinutes(previousEnd);
    if (prev != null && prev < end) {
        // 昼休み中に終わっていたら、昼休み明けから続ける
        const from = prev >= lunch.s && prev < lunch.e ? lunch.e : prev;
        presets.push({ key: 'continue', label: '前の続き', start: t(from), end: t(end) });
    }
    return presets.map(p => ({ ...p, hint: `${p.start}〜${p.end}` }));
};

/**
 * ワンタップ入力で時刻を入れる先の時間帯。
 * 管理者が時間数だけで入れた行（hours_only）は作業員の入力ではないので、入れる先にしない（上書きすると時間数が消える）。
 * 空いている時間帯 → 無ければ最後の時間帯（どちらも hours_only 以外）。入れる先が無ければ null（呼び出し側で枠を足す）。
 */
export const presetTargetSlot = (task) => {
    const slots = (task?.time_slots || []).filter(sl => !sl.hours_only);
    return slots.find(sl => !sl.start_time && !sl.end_time) || slots[slots.length - 1] || null;
};
