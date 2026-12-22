import { describe, expect, it } from 'vitest';
import { isFormChanged, unsavedGuardMessage } from './unsavedGuard';

describe('isFormChanged', () => {
    it('未入力どうしの違いは変更とみなさず、元に戻せば変更なしになる', () => {
        expect(isFormChanged({ name: null }, { name: '' })).toBe(false);
        expect(isFormChanged({}, { note: undefined })).toBe(false);
        expect(isFormChanged({ name: '佐藤' }, { name: '佐藤' })).toBe(false);
        expect(isFormChanged({ name: '佐藤' }, { name: '' })).toBe(true);
    });
    it('0 や false への変更、並びの違いは変更とみなす', () => {
        expect(isFormChanged({ days: '' }, { days: 0 })).toBe(true);
        expect(isFormChanged({ on: true }, { on: false })).toBe(true);
        expect(isFormChanged({ steps: [1, 2] }, { steps: [2, 1] })).toBe(true);
    });
    it('利用者の入力ではない項目は見ない', () => {
        expect(isFormChanged({ department_id: null }, { department_id: 3 }, ['department_id'])).toBe(false);
    });
});

describe('unsavedGuardMessage', () => {
    it('どの画面の入力かを出し、同じ名前は 1 つにまとめる', () => {
        expect(unsavedGuardMessage(['見積'])).toMatch(/^「見積」に保存していない変更があります。/);
        expect(unsavedGuardMessage(['基本設定', '基本設定', '早出の適用開始日'])).toMatch(/^「基本設定」「早出の適用開始日」に/);
    });
    it('名前が無くても文になる', () => {
        expect(unsavedGuardMessage([])).toMatch(/^保存していない変更があります。/);
    });
});
