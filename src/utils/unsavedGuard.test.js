import { describe, expect, it } from 'vitest';
import { unsavedGuardMessage } from './unsavedGuard';

describe('unsavedGuardMessage', () => {
    it('どの画面の入力かを出し、同じ名前は 1 つにまとめる', () => {
        expect(unsavedGuardMessage(['見積'])).toMatch(/^「見積」に保存していない変更があります。/);
        expect(unsavedGuardMessage(['基本設定', '基本設定', '早出の適用開始日'])).toMatch(/^「基本設定」「早出の適用開始日」に/);
    });
    it('名前が無くても文になる', () => {
        expect(unsavedGuardMessage([])).toMatch(/^保存していない変更があります。/);
    });
});
