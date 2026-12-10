import { describe, it, expect } from 'vitest';
import { buildTimePresets, latestEndTime, lunchBreakOf, presetTargetSlot } from './timePresets';
import { getSeasonConfig } from '../../utils/workTimeUtils';
import { HOURS } from './QuarterTimeSelect.jsx';

const summer = getSeasonConfig('2027-07-01');
const winter = getSeasonConfig('2027-01-15');

describe('buildTimePresets', () => {
    it('冬季は 8:00〜17:00、昼休みは 12:00〜13:00', () => {
        const p = Object.fromEntries(buildTimePresets(winter).map(x => [x.key, [x.start, x.end]]));
        expect(p.full).toEqual(['08:00', '17:00']);
        expect(p.am).toEqual(['08:00', '12:00']);
        expect(p.pm).toEqual(['13:00', '17:00']);
        expect(p.continue).toBeUndefined();
    });
    it('夏季の終業は 17:30', () => {
        const full = buildTimePresets(summer).find(x => x.key === 'full');
        expect(full.end).toBe('17:30');
    });
    it('前の続きはほかの作業の終了時刻から終業まで', () => {
        const c = buildTimePresets(winter, '10:30').find(x => x.key === 'continue');
        expect([c.start, c.end]).toEqual(['10:30', '17:00']);
    });
    it('昼休み中に終わっていたら昼休み明けから', () => {
        const c = buildTimePresets(winter, '12:00').find(x => x.key === 'continue');
        expect(c.start).toBe('13:00');
    });
    it('終業以降に終わっていれば前の続きは出さない', () => {
        expect(buildTimePresets(winter, '17:00').some(x => x.key === 'continue')).toBe(false);
    });
});

describe('latestEndTime', () => {
    it('いちばん遅い終了時刻を返す（空・日またぎは除く）', () => {
        expect(latestEndTime([
            { start_time: '08:00', end_time: '10:00' },
            { start_time: '13:00', end_time: '15:30' },
            { start_time: '', end_time: '' },
            { start_time: '22:00', end_time: '02:00', is_overnight: true },
        ])).toBe('15:30');
    });
    it('何も無ければ null', () => {
        expect(latestEndTime([])).toBeNull();
    });
});

describe('lunchBreakOf', () => {
    it('最も長い休憩を昼休みとみなす', () => {
        expect(lunchBreakOf(summer)).toEqual({ s: 720, e: 780 });
    });
});

describe('HOURS', () => {
    it('6時から並び、0〜5時は末尾', () => {
        expect(HOURS[0]).toBe('06');
        expect(HOURS.slice(-6)).toEqual(['00', '01', '02', '03', '04', '05']);
        expect(new Set(HOURS).size).toBe(24);
    });
});

describe('presetTargetSlot', () => {
    const slot = (id, start = '', end = '', extra = {}) => ({ slot_id: id, start_time: start, end_time: end, ...extra });
    it('空いている時間帯を選ぶ', () => {
        expect(presetTargetSlot({ time_slots: [slot('a', '08:00', '10:00'), slot('b')] }).slot_id).toBe('b');
    });
    it('空きが無ければ最後の時間帯', () => {
        expect(presetTargetSlot({ time_slots: [slot('a', '08:00', '10:00'), slot('b', '13:00', '15:00')] }).slot_id).toBe('b');
    });
    it('時間数だけの行は入れる先にしない', () => {
        const hoursOnly = slot('h', '', '', { hours_only: true, record_id: 9 });
        expect(presetTargetSlot({ time_slots: [hoursOnly, slot('b')] }).slot_id).toBe('b');
        expect(presetTargetSlot({ time_slots: [slot('a', '08:00', '10:00'), hoursOnly] }).slot_id).toBe('a');
        expect(presetTargetSlot({ time_slots: [hoursOnly] })).toBeNull();
    });
});
