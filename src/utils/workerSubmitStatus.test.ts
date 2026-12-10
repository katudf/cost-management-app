import { describe, it, expect } from 'vitest';
import {
    submitTargetKey,
    formatSentTime,
    latestUpdatedAt,
    getSubmitStatus,
    undeliveredReportsLabel,
} from './workerSubmitStatus';

describe('submitTargetKey', () => {
    it('作業員・現場・日付をつなぐ（id の型の違いは同じキー）', () => {
        expect(submitTargetKey(7, '12', '2026-12-01')).toBe('7|12|2026-12-01');
        expect(submitTargetKey('7', 12, '2026-12-01')).toBe(submitTargetKey(7, '12', '2026-12-01'));
        expect(submitTargetKey(null, undefined, null)).toBe('||');
    });
});

describe('formatSentTime', () => {
    it('端末の時刻で HH:MM（ゼロ埋め）', () => {
        const d = new Date(2026, 11, 1, 7, 5);
        expect(formatSentTime(d.toISOString())).toBe('07:05');
    });
    it('空・読めない値は空', () => {
        expect(formatSentTime('')).toBe('');
        expect(formatSentTime(null)).toBe('');
        expect(formatSentTime('あ')).toBe('');
    });
});

describe('latestUpdatedAt', () => {
    it('いちばん新しい updated_at（無い・読めない行は飛ばす）', () => {
        expect(latestUpdatedAt([
            { updated_at: '2026-12-01T08:00:00+09:00' },
            { updated_at: '2026-12-01T17:42:00+09:00' },
            { updated_at: null },
            { updated_at: 'x' },
            {},
        ])).toBe('2026-12-01T17:42:00+09:00');
    });
    it('無ければ null', () => {
        expect(latestUpdatedAt([])).toBeNull();
        expect(latestUpdatedAt(null)).toBeNull();
    });
});

describe('getSubmitStatus', () => {
    const key = submitTargetKey(7, 12, '2026-12-01');
    const at = new Date(2026, 11, 1, 17, 42).toISOString();
    const stamp = { key, at };

    it('送信中がいちばん優先', () => {
        expect(getSubmitStatus({ isSaving: true, hasUnsavedChanges: true, sentStamp: stamp, currentKey: key }))
            .toEqual({ kind: 'saving', label: '送信中…' });
    });

    it('次に未送信の変更', () => {
        expect(getSubmitStatus({ isSaving: false, hasUnsavedChanges: true, sentStamp: stamp, currentKey: key }))
            .toEqual({ kind: 'unsent', label: '未送信の入力があります' });
    });

    it('いま表示している作業員・現場・日付を送っていれば「送信済み HH:MM」', () => {
        expect(getSubmitStatus({ isSaving: false, hasUnsavedChanges: false, sentStamp: stamp, currentKey: key }))
            .toEqual({ kind: 'sent', label: '送信済み 17:42' });
    });

    it('時刻が分からなければ「送信済み」だけ', () => {
        expect(getSubmitStatus({ isSaving: false, hasUnsavedChanges: false, sentStamp: { key, at: '' }, currentKey: key }).label)
            .toBe('送信済み');
    });

    it('別の現場・日付の送信済みは出さない。何も無ければ none', () => {
        expect(getSubmitStatus({ isSaving: false, hasUnsavedChanges: false, sentStamp: stamp, currentKey: submitTargetKey(7, 12, '2026-12-02') }))
            .toEqual({ kind: 'none', label: '' });
        expect(getSubmitStatus({ isSaving: false, hasUnsavedChanges: false, sentStamp: null, currentKey: key }).kind).toBe('none');
    });
});

describe('undeliveredReportsLabel', () => {
    it('会社に届いていない日報 N件', () => {
        expect(undeliveredReportsLabel(3)).toBe('会社に届いていない日報 3件');
    });
});
