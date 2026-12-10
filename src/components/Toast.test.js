import { describe, it, expect } from 'vitest';
import { toastDuration, TOAST_DURATION_MS, trimToasts } from './Toast';

describe('toastDuration', () => {
    it('エラーは自動で消さない', () => {
        expect(toastDuration('error')).toBeNull();
    });
    it('種類ごとの既定値を返す', () => {
        expect(toastDuration('success')).toBe(TOAST_DURATION_MS.success);
        expect(toastDuration('warning')).toBe(TOAST_DURATION_MS.warning);
    });
    it('知らない種類は info と同じ', () => {
        expect(toastDuration('unknown')).toBe(TOAST_DURATION_MS.info);
    });
    it('呼び出し側の指定を優先する（null で消さない）', () => {
        expect(toastDuration('success', null)).toBeNull();
        expect(toastDuration('error', 3000)).toBe(3000);
    });
});

describe('trimToasts', () => {
    const t = (id, type) => ({ id, type });
    it('上限以下ならそのまま', () => {
        const list = [t(1, 'info'), t(2, 'error')];
        expect(trimToasts(list, 4)).toBe(list);
    });
    it('エラー以外を古い順に落とし、エラーは残す', () => {
        const list = [t(1, 'error'), t(2, 'success'), t(3, 'info'), t(4, 'success'), t(5, 'success')];
        expect(trimToasts(list, 4).map(x => x.id)).toEqual([1, 3, 4, 5]);
    });
    it('エラーだけなら上限を超えても全部残す', () => {
        const list = [t(1, 'error'), t(2, 'error'), t(3, 'error')];
        expect(trimToasts(list, 2).map(x => x.id)).toEqual([1, 2, 3]);
    });
});
