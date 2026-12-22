import { describe, it, expect } from 'vitest';
import { PROGRESS_STAGES, normalizeProgress, nudgeProgress } from './progressSteps';

describe('normalizeProgress', () => {
    it('未入力や数でないものは 0、範囲の外は 0〜100 に収める', () => {
        expect([null, undefined, '', 'abc', -5, 0, '45', 100, 120].map(normalizeProgress)).toEqual([0, 0, 0, 0, 0, 0, 45, 100, 100]);
    });
});

describe('nudgeProgress', () => {
    it('5 ずつ動く', () => {
        expect(nudgeProgress(45, 1)).toBe(50);
        expect(nudgeProgress(45, -1)).toBe(40);
        expect(nudgeProgress(null, 1)).toBe(5);
    });
    it('0 と 100 で止まる', () => {
        expect(nudgeProgress(0, -1)).toBe(0);
        expect(nudgeProgress(100, 1)).toBe(100);
    });
    it('5 の倍数でない値からは、押した向きの次の 5 の倍数へ移る', () => {
        expect(nudgeProgress(42, 1)).toBe(45);
        expect(nudgeProgress(42, -1)).toBe(40);
        expect(nudgeProgress(99, 1)).toBe(100);
    });
});

it('段階は 0% から 100% までの小さい順', () => {
    const values = PROGRESS_STAGES.map(s => s.value);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect([values[0], values.at(-1)]).toEqual([0, 100]);
});
