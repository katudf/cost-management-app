import { describe, it, expect } from 'vitest';
import { buildPendingRestore, consumePendingRestore } from './draftRestore';

const draft = (projectId: string | number, date: string, extra: Record<string, unknown> = {}) => ({
    selectedProjectId: projectId, selectedDate: date, ...extra,
});

describe('buildPendingRestore', () => {
    it('同じ現場・日付なら読み込みは走らないので null（id の型の違いは同じとみなす）', () => {
        expect(buildPendingRestore(draft(12, '2026-12-01'), '12', '2026-12-01')).toBeNull();
    });

    it('日付だけ違う: 両方の読み込みを待つ', () => {
        expect(buildPendingRestore(draft(12, '2026-12-02', { overtimeReason: '' }), 12, '2026-12-01')).toEqual({
            projectId: '12', date: '2026-12-02', loadApplied: false, breakApplied: false, hasReason: true,
        });
    });

    it('現場だけ違う: 休憩設定は読み直さないので breakApplied', () => {
        expect(buildPendingRestore(draft(13, '2026-12-01'), 12, '2026-12-01')).toEqual({
            projectId: '13', date: '2026-12-01', loadApplied: false, breakApplied: true, hasReason: false,
        });
    });
});

describe('consumePendingRestore', () => {
    it('目印が無ければ何もしない', () => {
        expect(consumePendingRestore(null, 'break', { date: '2026-12-01' })).toEqual({ applied: false, next: null });
    });

    it('日付も現場も違う: 休憩 → 読み込みの順に消し込み、最後に null。2回目は applied にならない', () => {
        const pending = buildPendingRestore(draft(13, '2026-12-02'), 12, '2026-12-01');
        const b = consumePendingRestore(pending, 'break', { date: '2026-12-02' });
        expect(b.applied).toBe(true);
        expect(b.next).toMatchObject({ breakApplied: true, loadApplied: false });
        // 元の目印は書き換えない
        expect(pending!.breakApplied).toBe(false);
        expect(consumePendingRestore(b.next, 'break', { date: '2026-12-02' })).toEqual({ applied: false, next: b.next });
        const l = consumePendingRestore(b.next, 'load', { projectId: '13', date: '2026-12-02' });
        expect(l).toEqual({ applied: true, next: null });
    });

    it('読み込みが先に動いても、後から動いた側が null にする', () => {
        const pending = buildPendingRestore(draft(13, '2026-12-02'), 12, '2026-12-01');
        const l = consumePendingRestore(pending, 'load', { projectId: 13, date: '2026-12-02' });
        expect(l.applied).toBe(true);
        expect(l.next).toMatchObject({ loadApplied: true, breakApplied: false });
        expect(consumePendingRestore(l.next, 'break', { date: '2026-12-02' })).toEqual({ applied: true, next: null });
    });

    it('現場だけ違う: 読み込み1回で null になる', () => {
        const pending = buildPendingRestore(draft(13, '2026-12-01'), 12, '2026-12-01');
        expect(consumePendingRestore(pending, 'break', { date: '2026-12-01' })).toEqual({ applied: false, next: pending });
        expect(consumePendingRestore(pending, 'load', { projectId: '13', date: '2026-12-01' })).toEqual({ applied: true, next: null });
    });

    it('別の現場・日付の読み込みでは消し込まない', () => {
        const pending = buildPendingRestore(draft(13, '2026-12-02'), 12, '2026-12-01');
        expect(consumePendingRestore(pending, 'load', { projectId: '12', date: '2026-12-02' })).toEqual({ applied: false, next: pending });
        expect(consumePendingRestore(pending, 'load', { projectId: '13', date: '2026-12-01' })).toEqual({ applied: false, next: pending });
        expect(consumePendingRestore(pending, 'break', { date: '2026-12-01' })).toEqual({ applied: false, next: pending });
    });
});
