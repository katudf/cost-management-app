import { describe, expect, it } from 'vitest';
import { createPaintItemSuggester, formatPaintPackage, groupPricesByProduct, parsePaintItemName, pricePerKg } from './paintItemUtils';

const linked = (sample_name, product_id, extra = {}) => ({
    item_key: sample_name, sample_name, status: 'linked', product_id, product_name: `製品${product_id}`, kind: '塗料', size_value: 16, size_unit: 'kg', color: null, ...extra,
});

describe('parsePaintItemName', () => {
    it.each([
        ['N　ｼﾘｺﾝﾙｰﾌ2　ﾆｭｰﾜｲﾝ　14K', { size_value: 14, size_unit: 'kg' }],
        ['ﾜｼﾝ ｴｺ ﾌﾛｱ 艶消 4L', { size_value: 4, size_unit: 'L', gloss: '艶消し' }],
        ['ﾎﾟﾘｴｽﾃﾙ FH123用硬化剤 20ml', { size_value: 20, size_unit: 'mL', kind: '硬化剤' }],
        ['ﾏｲﾃｨﾗｯｸ 500g', { size_value: 0.5, size_unit: 'kg' }],
        ['1液ﾌｧｲﾝｳﾚﾀﾝU100 白 5分艶有', { size_value: null, size_unit: null, gloss: '5分艶' }],
        ['ﾌｧｲﾝｼﾘｺﾝﾌﾚｯｼｭ2 L15-50D', { size_value: null }],
        ['ﾊｲﾎﾟﾝ20ﾌｧｲﾝｸﾞﾚｰ 塗料液 4.5kg', { size_value: 4.5, kind: '塗料', body: 'ハイポン20ファイングレー' }],
        [null, { size_value: null, kind: null, gloss: '', body: '' }],
    ])('%s', (name, wanted) => expect(parsePaintItemName(name)).toMatchObject(wanted));
});

describe('createPaintItemSuggester', () => {
    const suggest = createPaintItemSuggester([
        linked('ﾊｲﾎﾟﾝ20ﾌｧｲﾝｸﾞﾚｰ 塗料液 18kg', 1, { color: 'グレー' }),
        linked('ﾊｲﾎﾟﾝ20ﾌｧｲﾝ 硬化剤 2kg', 1, { kind: '硬化剤' }),
        linked('水性ｹﾝｴｰｽ N-90 16kg', 2, { color: 'N-90' }),
        { item_key: 'x', sample_name: 'ﾛｰﾗｰﾊﾞｹｯﾄ', status: 'excluded', excluded_reason: '塗料以外' },
        { item_key: 'y', sample_name: '水性ｹﾝｴｰｽ N-80 16kg', status: 'unclassified' },
    ]);
    it('似た品名の製品を候補にし、容量は新しい品名から読む', () => {
        expect(suggest({ item_key: 'a', sample_name: 'ﾊｲﾎﾟﾝ20ﾌｧｲﾝﾌﾞﾗｳﾝ 塗料液 4.5kg' })).toMatchObject({ product_id: 1, kind: '塗料', size_value: 4.5, color: 'ブラウン' });
        expect(suggest({ item_key: 'b', sample_name: '水性ケンエース 22-80B 5分艶 4kg' })).toMatchObject({ product_id: 2, size_value: 4, gloss: '5分艶', color: '22-80B' });
    });
    it('対象外の品名に似ていれば、対象外を候補にする', () => {
        expect(suggest({ item_key: 'c', sample_name: 'ﾛｰﾗｰﾊﾞｹｯﾄ 大' })).toMatchObject({ status: 'excluded', excluded_reason: '塗料以外' });
    });
    it('似たものが無ければ候補を出さない', () => {
        expect(suggest({ item_key: 'd', sample_name: 'まったく別の品' })).toBeNull();
        expect(suggest({ item_key: 'e', sample_name: '' })).toBeNull();
    });
});

describe('単価の表示', () => {
    it('容量を文字にする', () => {
        expect(formatPaintPackage({ kind: '塗料', size_value: '18.0', size_unit: 'kg' })).toBe('塗料 18kg');
        expect(formatPaintPackage({ kind: 'セット', size_value: null, size_unit: null })).toBe('セット 容量不明');
    });
    it('1kg あたりは kg のときだけ、円未満を切り捨てる', () => {
        expect(pricePerKg({ latest_price: 9780, size_value: 18, size_unit: 'kg' })).toBe(543);
        expect(pricePerKg({ latest_price: 9780, size_value: 16, size_unit: 'L' })).toBeNull();
        expect(pricePerKg({ latest_price: null, size_value: 18, size_unit: 'kg' })).toBeNull();
        expect(pricePerKg({ latest_price: 9780, size_value: null, size_unit: null })).toBeNull();
    });
    it('硬化剤の行が多くても、塗料を代表にする', () => {
        const base = { product_id: 1, size_value: 1, size_unit: 'kg', latest_price: 100 };
        const rows = [{ ...base, package_id: 1, kind: '硬化剤', line_count: 9 }, { ...base, package_id: 2, kind: '塗料', line_count: 2 }];
        expect(groupPricesByProduct(rows).get(1).main.package_id).toBe(2);
        expect(groupPricesByProduct(rows.slice(0, 1)).get(1).main.package_id).toBe(1);
    });
    it('製品ごとにまとめ、単価のある容量のうち行の多いものを代表にする', () => {
        const row = (package_id, kind, size_value, line_count, latest_price, purchased_in_year = false) => ({ package_id, product_id: 1, kind, size_value, size_unit: 'kg', line_count, latest_price, purchased_in_year });
        const entry = groupPricesByProduct([row(1, '硬化剤', 2, 30, null), row(2, '塗料', 4.5, 5, 6740, true), row(3, '塗料', 18, 20, 9780)]).get(1);
        expect(entry.packages.map((p) => p.package_id)).toEqual([3, 2, 1]);
        expect(entry.main.package_id).toBe(3);
        expect(entry.purchasedInYear).toBe(true);
    });
});
