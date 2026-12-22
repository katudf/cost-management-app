import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { SUPPLIER_LEDGER_ENTRY_TYPE } from '../utils/constants';

/**
 * 仕入先台帳（SupplierLedgerEntries）のデータアクセス（docs/specs/supplier-ledger.md）。
 *
 * 規約:
 * - エラーは throw する。トースト通知・ローディング表示は呼び出し側の責務
 * - フォーム入力の正規化（'' → null など）は呼び出し側で行い、ここは渡された行をそのまま書く
 *
 * 現場との紐付け（project_id）は DB のトリガーが工事CD（project_code）で付ける。
 */

const FETCH_PAGE_SIZE = 1000;
/** 一括登録・一括削除の 1 回あたりの件数 */
export const SUPPLIER_LEDGER_CHUNK_SIZE = 500;

/**
 * 全件を取得する（残高は全期間を足し上げて出すため、絞り込まずに取る）
 * @returns {Promise<Array<object>>} 仕入先・日付・並び順・id の順
 */
const fetchSupplierLedgerEntries = async () => {
    const { data, error } = await fetchAllPages(() => supabase
        .from('SupplierLedgerEntries')
        .select('*')
        .order('supplier_name', { ascending: true })
        .order('entry_date', { ascending: true })
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }), FETCH_PAGE_SIZE);
    if (error) throw error;
    return data || [];
};

/**
 * 現場に紐付いた仕入の行の金額だけを取得する（粗利の原価用）
 * @param {number} projectId
 */
export const fetchProjectLedgerCostRows = async (projectId) => {
    const { data, error } = await fetchAllPages(() => supabase
        .from('SupplierLedgerEntries')
        .select('id, entry_type, cost_element, amount_excl_tax, amount_incl_tax, tax_amount')
        .eq('project_id', projectId)
        .eq('entry_type', SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE)
        .order('id', { ascending: true }), FETCH_PAGE_SIZE);
    if (error) throw error;
    return data || [];
};

/**
 * 紐付け先の現場の候補（id・名前・工事コード）
 * @returns {Promise<Array<{id: number, name: string|null, project_code: string|null}>>}
 */
export const fetchSupplierLedgerProjectOptions = async () => {
    const { data, error } = await supabase
        .from('Projects')
        .select('id, name, project_code')
        .order('name', { ascending: true });
    if (error) throw error;
    return data || [];
};

/**
 * 1 件登録し、登録後の行（トリガーで付いた project_id を含む）を返す
 * @param {object} entry
 */
export const insertSupplierLedgerEntry = async (entry) => {
    const { data, error } = await supabase
        .from('SupplierLedgerEntries')
        .insert([entry])
        .select();
    if (error) throw error;
    return data ? data[0] : null;
};

/**
 * まとめて登録する（取込用）。チャンク分割は呼び出し側
 * @param {Array<object>} entries
 */
export const insertSupplierLedgerEntries = async (entries) => {
    const { error } = await supabase
        .from('SupplierLedgerEntries')
        .insert(entries);
    if (error) throw error;
};

/**
 * 1 件更新し、更新後の行を返す
 * @param {number} id
 * @param {object} updates `id` / `created_at` / `updated_at` は含めないこと
 */
export const updateSupplierLedgerEntry = async (id, updates) => {
    const { data, error } = await supabase
        .from('SupplierLedgerEntries')
        .update(updates)
        .eq('id', id)
        .select();
    if (error) throw error;
    return data ? data[0] : null;
};

/**
 * まとめて削除する（1 件でも可）
 * @param {Array<number>} ids
 */
export const deleteSupplierLedgerEntries = async (ids) => {
    for (let i = 0; i < ids.length; i += SUPPLIER_LEDGER_CHUNK_SIZE) {
        const { error } = await supabase
            .from('SupplierLedgerEntries')
            .delete()
            .in('id', ids.slice(i, i + SUPPLIER_LEDGER_CHUNK_SIZE));
        if (error) throw error;
    }
};

/**
 * 台帳の一覧を持つフック。マウント時に取得する
 * @param {object} [options]
 * @param {(error: Error) => void} [options.onError]
 * @returns {{entries: Array<object>, setEntries: Function, projects: Array<object>, isLoading: boolean, refetch: Function}}
 */
export const useSupplierLedger = (options = {}) => {
    const { onError } = options;
    const [entries, setEntries] = useState([]);
    const [projects, setProjects] = useState([]);
    const [isLoading, setIsLoading] = useState(true);

    const onErrorRef = useRef(onError);
    useEffect(() => {
        onErrorRef.current = onError;
    }, [onError]);

    const refetch = useCallback(async () => {
        try {
            setIsLoading(true);
            const [data, projectOptions] = await Promise.all([
                fetchSupplierLedgerEntries(),
                fetchSupplierLedgerProjectOptions(),
            ]);
            setEntries(data);
            setProjects(projectOptions);
            return data;
        } catch (error) {
            console.error(error);
            if (onErrorRef.current) onErrorRef.current(error);
            throw error;
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        refetch().catch(() => { /* onError で通知済み */ });
    }, [refetch]);

    return { entries, setEntries, projects, isLoading, refetch };
};
