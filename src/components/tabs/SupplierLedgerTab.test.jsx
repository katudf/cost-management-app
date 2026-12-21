import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const ENTRIES = [
    { id: 1, entry_date: '2022-06-30', entry_type: '仕入', cost_element: '材料費', supplier_name: 'エス・オー', project_code: '888000',
        project_name: '在庫分', project_id: null, item_name: '6月分仕入', quantity: 1, amount_incl_tax: 103675, tax_amount: 9425,
        source_balance: 103675, sort_order: 1 },
    { id: 2, entry_date: '2022-07-09', entry_type: '仕入', cost_element: '材料費', supplier_name: 'エス・オー', project_code: '4-006000',
        project_name: '管理棟階段壁修繕工事', project_id: 7, item_name: 'ﾋﾞｭｰﾄｯﾌﾟ', quantity: 1, unit_price: 5400, amount_incl_tax: 5940,
        tax_amount: 540, source_balance: 109615, sort_order: 2 },
    { id: 3, entry_date: '2022-07-30', entry_type: '現金', supplier_name: 'エス・オー', item_name: '6月分現金払',
        payment_amount: 103675, source_balance: 9999, sort_order: 3 },
];

vi.mock('../../hooks/useSupplierLedger', () => ({
    useSupplierLedger: () => ({
        entries: ENTRIES,
        setEntries: () => {},
        projects: [{ id: 7, name: '管理棟階段壁修繕工事', project_code: '4-006000' }],
        isLoading: false,
        refetch: () => Promise.resolve([]),
    }),
    insertSupplierLedgerEntry: vi.fn(),
    insertSupplierLedgerEntries: vi.fn(),
    updateSupplierLedgerEntry: vi.fn(),
    deleteSupplierLedgerEntries: vi.fn(),
    SUPPLIER_LEDGER_CHUNK_SIZE: 500,
}));
vi.mock('../Toast', () => ({ useToast: () => ({ showToast: () => {} }) }));
vi.mock('../ConfirmProvider', () => ({ useConfirm: () => ({ confirm: () => Promise.resolve(true) }) }));

const { default: SupplierLedgerTab } = await import('./SupplierLedgerTab');

describe('SupplierLedgerTab', () => {
    const html = renderToStaticMarkup(<SupplierLedgerTab />);

    it('台帳の列と行を出す', () => {
        for (const h of ['日付', '区分', '要素', '仕入先', '工事CD', '工事名', '名称', '税込金額', '支払金額', '差引残高']) {
            expect(html).toContain(`>${h}</th>`);
        }
        expect(html).toContain('6月分現金払');
        expect(html).toContain('3 件');
    });

    it('差引残高を仕入先ごとに計算し、元の残高と合わない行に印を付ける', () => {
        expect(html).toContain('109,615');
        expect(html).toContain('5,940'); // 3 行目の計算後の残高（PDF は 9,999）
        expect(html).toContain('元データの差引残高: 9,999');
        expect(html).toContain('元の差引残高と合わない行 1 件');
    });

    it('合計行に税込・支払の合計を出す', () => {
        expect(html).toContain('合計（絞り込んだ 3 件）');
        expect(html).toContain('109,615');
        expect(html).toContain('103,675');
    });

    it('登録・取込のボタンと、アイコンボタンの名前がある', () => {
        expect(html).toContain('新規登録');
        expect(html).toContain('仕入明細表を取り込む');
        expect(html).toContain('aria-label="編集"');
        expect(html).toContain('aria-label="削除"');
    });
});
