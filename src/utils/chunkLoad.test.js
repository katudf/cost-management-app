import { describe, it, expect } from 'vitest';
import { isChunkLoadError, shouldReloadForChunkError } from './chunkLoad';

const memoryStorage = () => {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
    };
};

describe('isChunkLoadError', () => {
    it('ブラウザごとのチャンク読み込み失敗のメッセージを判定する', () => {
        expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/a.js'))).toBe(true);
        expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
        expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    });
    it('ふつうのエラーは対象外', () => {
        expect(isChunkLoadError(new Error('network down'))).toBe(false);
        expect(isChunkLoadError(null)).toBe(false);
    });
});

describe('shouldReloadForChunkError', () => {
    const err = new TypeError('Failed to fetch dynamically imported module');

    it('初回は再読み込みする', () => {
        expect(shouldReloadForChunkError(err, memoryStorage(), 1_000_000)).toBe(true);
    });
    it('30秒以内に続けて失敗したら再読み込みしない（ループ防止）', () => {
        const s = memoryStorage();
        expect(shouldReloadForChunkError(err, s, 1_000_000)).toBe(true);
        expect(shouldReloadForChunkError(err, s, 1_010_000)).toBe(false);
    });
    it('時間が空けばもう一度再読み込みする', () => {
        const s = memoryStorage();
        shouldReloadForChunkError(err, s, 1_000_000);
        expect(shouldReloadForChunkError(err, s, 1_040_000)).toBe(true);
    });
    it('チャンク以外のエラーでは再読み込みしない', () => {
        expect(shouldReloadForChunkError(new Error('x'), memoryStorage(), 1)).toBe(false);
    });
});
