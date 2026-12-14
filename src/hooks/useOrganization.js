import { useState, useCallback } from 'react';
import { supabase } from '../lib/supabase';

/**
 * 組織表（部署・所属・承認者）のデータアクセス。docs/specs/organization-chart.md
 * 書き込みは事務・管理者だけ（RLS）。トースト通知は呼び出し側の責務。
 */

const DEPARTMENT_COLUMNS = 'id, name, parent_id, head_worker_id, head_title, display_order, is_active';

/** 部署の一覧（廃止した部署を含む） */
export async function fetchDepartments() {
    const { data, error } = await supabase
        .from('departments')
        .select(DEPARTMENT_COLUMNS)
        .order('display_order', { ascending: true })
        .order('id', { ascending: true });
    if (error) throw error;
    return data || [];
}

/** 組織の画面で使う社員（自社の社員だけ。退職者を含む） */
export async function fetchOrganizationEmployees() {
    const { data, error } = await supabase
        .from('Workers')
        .select('id, name, kana, worker_type, department_id, resignation_date, display_order')
        .is('subcontractor_id', null)
        .order('display_order', { ascending: true, nullsFirst: false });
    if (error) throw error;
    return (data || []).filter(w => w.name && w.name.trim() !== '');
}

const toDepartmentPayload = (form) => ({
    name: (form.name || '').trim(),
    parent_id: form.parent_id || null,
    head_worker_id: form.head_worker_id || null,
    head_title: (form.head_title || '').trim() || null,
    display_order: Number(form.display_order) || 0,
    is_active: form.is_active !== false,
});

/** 部署を追加する */
export async function createDepartment(form) {
    const { data, error } = await supabase.from('departments').insert([toDepartmentPayload(form)]).select(DEPARTMENT_COLUMNS);
    if (error) throw error;
    return data?.[0] || null;
}

/** 部署を更新する（RLS で 0 件になったら権限なしとして失敗させる） */
export async function updateDepartment(id, form) {
    const { data, error } = await supabase.from('departments').update(toDepartmentPayload(form)).eq('id', id).select(DEPARTMENT_COLUMNS);
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('更新する権限がないか、部署が見つかりません。');
    return data[0];
}

/** 部署を消す（使われている部署は DB の外部キーで失敗する。その場合は廃止を使う） */
export async function deleteDepartment(id) {
    const { data, error } = await supabase.from('departments').delete().eq('id', id).select('id');
    if (error) {
        if (error.code === '23503') throw new Error('下の部署や所属している社員がいるため消せません。廃止にしてください。');
        throw error;
    }
    if (!data || data.length === 0) throw new Error('削除する権限がないか、部署が見つかりません。');
}

/** 社員の所属部署を変える（null で所属なし） */
export async function setWorkerDepartment(workerId, departmentId) {
    const { data, error } = await supabase
        .from('Workers').update({ department_id: departmentId || null }).eq('id', workerId).select('id, department_id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('更新する権限がないか、社員が見つかりません。');
    return data[0];
}

/** 社員の今の所属部署（編集画面を開いたときに、古い一覧の値ではなく DB の値を出すため） */
export async function fetchWorkerDepartmentId(workerId) {
    const { data, error } = await supabase.from('Workers').select('department_id').eq('id', workerId).maybeSingle();
    if (error) throw error;
    return data?.department_id ?? null;
}

/**
 * その社員の承認者（下の段から順）。
 * @returns {Promise<Array<{ step: number, department_id: number, approver_worker_id: number }>>}
 */
export async function fetchApprovalChain(workerId) {
    const { data, error } = await supabase.rpc('resolve_approval_chain', { p_worker_id: workerId });
    if (error) throw error;
    return data || [];
}

/** 部署の一覧を持つフック（社員の編集画面の所属部署の選択肢など） */
export function useDepartments() {
    const [departments, setDepartments] = useState([]);
    const [isLoading, setIsLoading] = useState(false);
    const reload = useCallback(async () => {
        setIsLoading(true);
        try {
            setDepartments(await fetchDepartments());
        } finally {
            setIsLoading(false);
        }
    }, []);
    return { departments, isLoading, reload };
}
