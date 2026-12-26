import { describe, expect, it } from 'vitest';
import { errorReason, isNetworkError } from './errorMessage';

const JAPANESE_ONLY = /^[^A-Za-z]*$/;

describe('errorReason', () => {
    it('DB や画面が返した日本語の理由は、そのまま見せる', () => {
        expect(errorReason({ code: '22023', message: 'この申請は承認待ちではありません。' })).toBe('この申請は承認待ちではありません。');
        expect(errorReason(new Error('顧客を選択してください。'))).toBe('顧客を選択してください。');
    });
    it.each([
        [{ code: '23505', message: 'duplicate key value violates unique constraint "x"' }, '同じ内容'],
        [{ code: '42501', message: 'new row violates row-level security policy' }, '権限'],
        [{ code: 'PGRST301', message: 'JWT expired' }, '期限'],
        [{ code: '57014', message: 'canceling statement due to statement timeout' }, '時間がかかりすぎ'],
        [{ status: 503, message: 'Service Unavailable' }, 'サーバー'],
        [{ message: 'TypeError: Failed to fetch' }, '通信'],
        [{ message: 'TypeError: Load failed' }, '通信'], // iPhone の Safari
        [new Error('Failed to fetch dynamically imported module: https://x/a.js'), '更新'],
    ])('英語の %o を日本語にする', (error, word) => {
        const text = errorReason(error);
        expect(text).toContain(word);
        expect(text).toMatch(JAPANESE_ONLY);
    });
    it('英語の文が日本語の値を引用しているだけなら、理由とみなさない', () => {
        expect(errorReason({ code: '22P02', message: 'invalid input syntax for type numeric: "三"' })).toBe('入力した値の形が正しくありません');
        expect(errorReason(new SyntaxError('Unexpected token \'三\', "三" is not valid JSON'))).toMatch(JAPANESE_ONLY);
        expect(errorReason({ code: '42501', message: '"田中"さんは、この現場の職長ではありません。' })).toBe('"田中"さんは、この現場の職長ではありません。');
    });
    it('分からないエラーは、英語を出さずに番号だけ添える', () => {
        expect(errorReason(new TypeError("Cannot read properties of undefined (reading 'id')"))).toMatch(JAPANESE_ONLY);
        expect(errorReason({ code: 'XX000', message: 'boom' })).toContain('番号: XX000');
        expect(errorReason({ code: 'XX000', message: 'boom' }, '送れませんでした')).toBe('送れませんでした');
        expect(errorReason(null)).toMatch(JAPANESE_ONLY);
        expect(errorReason(undefined, '失敗しました')).toBe('失敗しました');
    });
});

describe('isNetworkError', () => {
    it('ブラウザごとの通信エラーを見分け、サーバーのエラーとは区別する', () => {
        ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'].forEach((m) => expect(isNetworkError(new TypeError(m))).toBe(true));
        expect(isNetworkError({ code: '42501', message: 'permission denied' })).toBe(false);
        expect(isNetworkError(new Error('Failed to fetch dynamically imported module: x'))).toBe(false);
        expect(isNetworkError(null)).toBe(false);
    });
});
