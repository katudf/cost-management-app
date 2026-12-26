import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Network, Plus, Edit3, Trash2, Save, X, Users, ArrowRight, Loader2, AlertTriangle } from 'lucide-react';
import { useToast } from '../../Toast';
import { useConfirm } from '../../ConfirmProvider';
import { useAuth } from '../../../hooks/useAuth';
import { canUseAdminApp } from '../../../utils/constants';
import { isResigned } from '../../../utils/resignation';
import {
    fetchDepartments, fetchOrganizationEmployees, createDepartment, updateDepartment,
    deleteDepartment, setWorkerDepartment, fetchApprovalChain,
} from '../../../hooks/useOrganization';
import { flattenDepartmentTree, getDescendantIds, departmentPath } from '../../../utils/organizationUtils';
import { errorReason } from '../../../utils/errorMessage';

const EMPTY_FORM = { id: null, name: '', parent_id: '', head_worker_id: '', head_title: '', display_order: 0, is_active: true };

/**
 * 組織（部署の階層・部署長・所属）の設定。docs/specs/organization-chart.md §4.1
 * 編集できるのは事務・管理者（RLS と同じ）。承認者の流れは DB の resolve_approval_chain() で確かめる。
 */
export default function OrganizationSettings() {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const { currentStaff } = useAuth();
    const canEdit = canUseAdminApp(currentStaff?.role);

    const [departments, setDepartments] = useState([]);
    const [employees, setEmployees] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [form, setForm] = useState(null); // 部署の追加・編集フォーム
    const [selectedDeptId, setSelectedDeptId] = useState(null);
    const [previewWorkerId, setPreviewWorkerId] = useState('');
    const [previewChain, setPreviewChain] = useState(null);

    const load = useCallback(async () => {
        setIsLoading(true);
        try {
            const [depts, emps] = await Promise.all([fetchDepartments(), fetchOrganizationEmployees()]);
            setDepartments(depts);
            setEmployees(emps);
        } catch (error) {
            console.error('組織の読み込みエラー:', error);
            showToast('組織の読み込みに失敗しました', 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast]);

    useEffect(() => { load(); }, [load]);

    const tree = useMemo(() => flattenDepartmentTree(departments), [departments]);
    // 退職日が先の日付の人はまだ在籍（DB の is_resigned() と同じ判定）
    const activeEmployees = useMemo(() => employees.filter(w => !isResigned(w.resignation_date)), [employees]);
    const employeeById = useMemo(() => new Map(employees.map(w => [w.id, w])), [employees]);
    const membersOf = useCallback(
        (deptId) => activeEmployees.filter(w => w.department_id === deptId),
        [activeEmployees],
    );
    const unassigned = useMemo(() => activeEmployees.filter(w => !w.department_id), [activeEmployees]);
    const activeDepartments = useMemo(() => tree.filter(d => d.is_active), [tree]);

    // 承認の流れの確認（設定の確かめ用）
    useEffect(() => {
        if (!previewWorkerId) {
            setPreviewChain(null);
            return;
        }
        let cancelled = false;
        fetchApprovalChain(Number(previewWorkerId))
            .then(chain => { if (!cancelled) setPreviewChain(chain); })
            .catch(error => {
                console.error('承認者の取得エラー:', error);
                if (!cancelled) showToast('承認者の取得に失敗しました', 'error');
            });
        return () => { cancelled = true; };
    }, [previewWorkerId, departments, employees, showToast]);

    const handleSaveDepartment = async () => {
        if (!form.name.trim()) {
            showToast('部署名を入れてください', 'error');
            return;
        }
        setIsSaving(true);
        try {
            if (form.id) {
                await updateDepartment(form.id, { ...form, parent_id: Number(form.parent_id) || null, head_worker_id: Number(form.head_worker_id) || null });
                showToast('部署を更新しました', 'success');
            } else {
                await createDepartment({ ...form, parent_id: Number(form.parent_id) || null, head_worker_id: Number(form.head_worker_id) || null });
                showToast('部署を追加しました', 'success');
            }
            setForm(null);
            await load();
        } catch (error) {
            console.error('部署の保存エラー:', error);
            showToast(`部署を保存できませんでした: ${errorReason(error)}`, 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleDeleteDepartment = async (dept) => {
        const ok = await confirm({
            title: '部署の削除',
            message: `「${dept.name}」を削除しますか？\n下の部署や所属している社員がいるときは消せません（廃止にしてください）。`,
            confirmText: '削除する',
            variant: 'danger',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            await deleteDepartment(dept.id);
            showToast('部署を削除しました', 'success');
            if (selectedDeptId === dept.id) setSelectedDeptId(null);
            await load();
        } catch (error) {
            console.error('部署の削除エラー:', error);
            showToast(errorReason(error), 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleMoveWorker = async (worker, departmentId) => {
        setIsSaving(true);
        try {
            await setWorkerDepartment(worker.id, departmentId);
            setEmployees(prev => prev.map(w => (w.id === worker.id ? { ...w, department_id: departmentId || null } : w)));
        } catch (error) {
            console.error('所属の変更エラー:', error);
            showToast(`所属を変えられませんでした: ${errorReason(error)}`, 'error');
        } finally {
            setIsSaving(false);
        }
    };

    // 親の選択肢: 自分と自分の下の部署・廃止した部署は選べない
    const parentOptions = useMemo(() => {
        const excluded = form?.id ? getDescendantIds(departments, form.id) : new Set();
        return activeDepartments.filter(d => !excluded.has(d.id));
    }, [form, departments, activeDepartments]);

    const selectedDept = tree.find(d => d.id === selectedDeptId) || null;

    if (isLoading) {
        return (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 text-center text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" /> 読み込み中...
            </div>
        );
    }

    return (
        <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
                <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
                    <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                        <Network className="text-blue-500" /> 組織（部署・部署長・所属）
                    </h3>
                    {canEdit && (
                        <button
                            onClick={() => setForm({ ...EMPTY_FORM })}
                            disabled={isSaving}
                            className="px-4 py-2 rounded-lg font-bold text-sm bg-blue-600 text-white hover:bg-blue-700 transition flex items-center gap-1 disabled:opacity-50"
                        >
                            <Plus size={16} /> 部署を追加
                        </button>
                    )}
                </div>
                <p className="text-xs text-slate-500 mb-4">
                    有給などの承認は、申請した人の部署の部署長 → その上の部署の部署長の順に回ります。部署長が空席・本人のときは、その段を飛ばします。
                </p>

                {form && (
                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 mb-4">
                        <h4 className="font-bold text-slate-700 mb-3">{form.id ? '部署の編集' : '部署の追加'}</h4>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <label className="block">
                                <span className="block text-xs font-bold text-slate-500 mb-1">部署名 <span className="text-red-500">*</span></span>
                                <input
                                    type="text"
                                    value={form.name}
                                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                                    className="w-full border-2 border-slate-200 p-2 rounded-lg font-bold text-slate-700 outline-none focus:border-blue-500"
                                    placeholder="例: 工事部"
                                />
                            </label>
                            <label className="block">
                                <span className="block text-xs font-bold text-slate-500 mb-1">上の部署</span>
                                <select
                                    value={form.parent_id ?? ''}
                                    onChange={(e) => setForm({ ...form, parent_id: e.target.value })}
                                    className="w-full border-2 border-slate-200 p-2 rounded-lg font-bold text-sm text-slate-700 outline-none focus:border-blue-500"
                                >
                                    <option value="">（なし：最上位）</option>
                                    {parentOptions.map(d => (
                                        <option key={d.id} value={d.id}>{'　'.repeat(d.depth)}{d.name}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="block">
                                <span className="block text-xs font-bold text-slate-500 mb-1">部署長</span>
                                <select
                                    value={form.head_worker_id ?? ''}
                                    onChange={(e) => setForm({ ...form, head_worker_id: e.target.value })}
                                    className="w-full border-2 border-slate-200 p-2 rounded-lg font-bold text-sm text-slate-700 outline-none focus:border-blue-500"
                                >
                                    <option value="">（空席）</option>
                                    {activeEmployees.map(w => (
                                        <option key={w.id} value={w.id}>{w.name}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="block">
                                <span className="block text-xs font-bold text-slate-500 mb-1">役職名（表示用）</span>
                                <input
                                    type="text"
                                    value={form.head_title ?? ''}
                                    onChange={(e) => setForm({ ...form, head_title: e.target.value })}
                                    className="w-full border border-slate-200 p-2 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                                    placeholder="例: 部長"
                                />
                            </label>
                            <label className="block">
                                <span className="block text-xs font-bold text-slate-500 mb-1">並び順</span>
                                <input
                                    type="number"
                                    min="0"
                                    value={form.display_order ?? 0}
                                    onChange={(e) => setForm({ ...form, display_order: e.target.value })}
                                    className="w-full border border-slate-200 p-2 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                                />
                            </label>
                            {form.id && (
                                <label className="inline-flex items-center gap-2 self-end pb-2 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        checked={form.is_active === false}
                                        onChange={(e) => setForm({ ...form, is_active: !e.target.checked })}
                                        className="w-4 h-4 rounded border-slate-300 text-blue-600"
                                    />
                                    <span className="text-sm font-bold text-slate-600">廃止する（下の部署・所属者がいると廃止できません）</span>
                                </label>
                            )}
                        </div>
                        <div className="flex justify-end gap-2 mt-4">
                            <button
                                onClick={() => setForm(null)}
                                disabled={isSaving}
                                className="px-4 py-2 rounded-lg font-bold text-sm text-slate-500 bg-white border border-slate-200 hover:bg-slate-100 flex items-center gap-1 disabled:opacity-50"
                            >
                                <X size={16} /> キャンセル
                            </button>
                            <button
                                onClick={handleSaveDepartment}
                                disabled={isSaving || !form.name.trim()}
                                className="px-4 py-2 rounded-lg font-bold text-sm bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-1 disabled:opacity-50"
                            >
                                <Save size={16} /> {form.id ? '更新する' : '追加する'}
                            </button>
                        </div>
                    </div>
                )}

                {tree.length === 0 ? (
                    <p className="text-sm text-slate-400 font-bold py-6 text-center">部署がまだありません。「部署を追加」から作ってください。</p>
                ) : (
                    <ul className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                        {tree.map(dept => {
                            const head = dept.head_worker_id ? employeeById.get(dept.head_worker_id) : null;
                            const headVacant = !head || isResigned(head.resignation_date);
                            const count = membersOf(dept.id).length;
                            return (
                                <li
                                    key={dept.id}
                                    className={`flex flex-wrap items-center gap-3 px-4 py-2.5 ${selectedDeptId === dept.id ? 'bg-blue-50' : 'bg-white'} ${dept.is_active ? '' : 'opacity-50'}`}
                                    style={{ paddingLeft: `${16 + dept.depth * 24}px` }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => setSelectedDeptId(dept.id)}
                                        className="font-bold text-slate-800 hover:text-blue-700 text-left"
                                    >
                                        {dept.name}
                                    </button>
                                    {!dept.is_active && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-600">廃止</span>}
                                    <span className={`text-xs font-bold ${headVacant ? 'text-amber-600' : 'text-slate-500'}`}>
                                        {dept.head_title || '部署長'}：{headVacant ? (head ? `${head.name}（退職）` : '空席') : head.name}
                                    </span>
                                    <span className="text-xs text-slate-400 flex items-center gap-1"><Users size={12} /> {count}人</span>
                                    {canEdit && (
                                        <div className="ml-auto flex items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => setForm({ ...EMPTY_FORM, parent_id: dept.id })}
                                                disabled={isSaving || !dept.is_active}
                                                aria-label={`${dept.name}の下に部署を追加`}
                                                title="下に部署を追加"
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-green-600 hover:bg-green-50 disabled:opacity-40"
                                            >
                                                <Plus size={16} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setForm({
                                                    ...EMPTY_FORM, ...dept,
                                                    parent_id: dept.parent_id ?? '', head_worker_id: dept.head_worker_id ?? '',
                                                })}
                                                disabled={isSaving}
                                                aria-label={`${dept.name}を編集`}
                                                title="編集"
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 disabled:opacity-40"
                                            >
                                                <Edit3 size={16} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDeleteDepartment(dept)}
                                                disabled={isSaving}
                                                aria-label={`${dept.name}を削除`}
                                                title="削除"
                                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>

            {unassigned.length > 0 && (
                <div className="bg-amber-50 rounded-xl border border-amber-200 p-5">
                    <h4 className="font-bold text-amber-800 mb-1 flex items-center gap-2">
                        <AlertTriangle size={18} /> 所属のない社員（{unassigned.length}人）
                    </h4>
                    <p className="text-xs text-amber-700 mb-3">所属がないと承認者が決まらず、申請は事務・管理者が代わりに承認することになります。</p>
                    <MemberList members={unassigned} departments={activeDepartments} canEdit={canEdit} disabled={isSaving} onMove={handleMoveWorker} />
                </div>
            )}

            {selectedDept && (
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                    <h4 className="font-bold text-slate-700 mb-3">
                        {departmentPath(departments, selectedDept.id)} の所属（{membersOf(selectedDept.id).length}人）
                    </h4>
                    <MemberList members={membersOf(selectedDept.id)} departments={activeDepartments} canEdit={canEdit} disabled={isSaving} onMove={handleMoveWorker} />
                </div>
            )}

            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5">
                <h4 className="font-bold text-slate-700 mb-3">承認の流れを確かめる</h4>
                <select
                    value={previewWorkerId}
                    onChange={(e) => setPreviewWorkerId(e.target.value)}
                    aria-label="承認の流れを確かめる社員"
                    className="border-2 border-slate-200 p-2 rounded-lg font-bold text-sm text-slate-700 outline-none focus:border-blue-500 min-w-[220px]"
                >
                    <option value="">社員を選ぶ</option>
                    {activeEmployees.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
                {previewChain && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm font-bold">
                        <span className="text-slate-700">{employeeById.get(Number(previewWorkerId))?.name}</span>
                        {previewChain.length === 0 ? (
                            <span className="text-amber-700 flex items-center gap-1"><ArrowRight size={14} /> 承認者なし（事務・管理者が代わりに承認）</span>
                        ) : previewChain.map(s => {
                            const dept = departments.find(d => d.id === s.department_id);
                            return (
                                <span key={s.step} className="flex items-center gap-2 text-blue-700">
                                    <ArrowRight size={14} className="text-slate-400" />
                                    {s.step}段目：{employeeById.get(s.approver_worker_id)?.name || `#${s.approver_worker_id}`}
                                    <span className="text-xs text-slate-400">（{dept?.name}{dept?.head_title ? ` ${dept.head_title}` : ''}）</span>
                                </span>
                            );
                        })}
                    </div>
                )}
                {previewChain && previewChain.length > 2 && (
                    <p className="text-xs text-slate-400 mt-2">有給の承認は下から2段目までを使います。</p>
                )}
            </div>
        </div>
    );
}

/** 所属の一覧。部署のプルダウンで別の部署へ移す */
const MemberList = ({ members, departments, canEdit, disabled, onMove }) => {
    if (members.length === 0) return <p className="text-sm text-slate-400 font-bold">所属している社員はいません。</p>;
    return (
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {members.map(w => (
                <li key={w.id} className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
                    <span className="font-bold text-slate-700 flex-1">{w.name}</span>
                    {canEdit ? (
                        <select
                            value={w.department_id ?? ''}
                            onChange={(e) => onMove(w, e.target.value ? Number(e.target.value) : null)}
                            disabled={disabled}
                            aria-label={`${w.name}の所属部署`}
                            className="border border-slate-200 rounded-lg px-2 py-1 text-sm font-bold text-slate-600 disabled:opacity-50"
                        >
                            <option value="">（所属なし）</option>
                            {departments.map(d => <option key={d.id} value={d.id}>{'　'.repeat(d.depth)}{d.name}</option>)}
                        </select>
                    ) : null}
                </li>
            ))}
        </ul>
    );
};
