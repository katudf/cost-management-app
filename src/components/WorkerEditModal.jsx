import React, { useEffect } from 'react';
import { User } from 'lucide-react';
import {
    WORKER_TYPE, WORKER_TYPE_LIST, EMPLOYMENT_TYPE, EMPLOYMENT_TYPE_LABEL, EMPLOYMENT_TYPE_LIST,
} from '../utils/constants';
import { defaultPaidLeaveEligible } from '../utils/employeeUtils';
import { useDepartments, fetchWorkerDepartmentId } from '../hooks/useOrganization';
import { flattenDepartmentTree } from '../utils/organizationUtils';

const WorkerEditModal = ({ isOpen, editingWorker, setEditingWorker, onClose, onSave }) => {
    // 所属部署の選択肢（docs/specs/organization-chart.md §4.2）。開いたときに読み直す
    const { departments, reload: reloadDepartments } = useDepartments();
    useEffect(() => {
        if (!isOpen) return;
        reloadDepartments().catch(error => console.error('部署の取得エラー:', error));
    }, [isOpen, reloadDepartments]);
    // 所属は設定タブの「組織」でも変わるので、開いたときに DB の値で置き換える（まだ選び直していなければ）
    const editingWorkerId = editingWorker?.id;
    useEffect(() => {
        if (!isOpen || !editingWorkerId) return;
        let cancelled = false;
        fetchWorkerDepartmentId(editingWorkerId)
            .then(departmentId => {
                if (cancelled) return;
                setEditingWorker(prev => (prev && prev.id === editingWorkerId && !prev.department_changed
                    ? { ...prev, department_id: departmentId } : prev));
            })
            .catch(error => console.error('所属部署の取得エラー:', error));
        return () => { cancelled = true; };
    }, [isOpen, editingWorkerId, setEditingWorker]);

    if (!isOpen || !editingWorker) return null;
    // 廃止した部署は選ばせない（今その部署に入っている人は、そのまま表示する）
    const departmentOptions = flattenDepartmentTree(departments)
        .filter(d => d.is_active || d.id === editingWorker.department_id);

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
            <div className="bg-white rounded-xl shadow-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
                <h3 className="text-xl font-bold text-slate-800 mb-6 flex items-center gap-2 border-b pb-3">
                    <User className="text-blue-500" />
                    {editingWorker.id ? '作業員情報の編集' : '新規作業員の追加'}
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">氏名 <span className="text-red-500">*</span></label>
                        <input
                            type="text"
                            value={editingWorker.name || ''}
                            onChange={(e) => setEditingWorker({ ...editingWorker, name: e.target.value })}
                            className="w-full border-2 border-slate-200 p-2.5 rounded-lg font-bold text-slate-700 outline-none focus:border-blue-500"
                            placeholder="例: 佐藤 太郎"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">ふりがな</label>
                        <input
                            type="text"
                            value={editingWorker.kana || ''}
                            onChange={(e) => setEditingWorker({ ...editingWorker, kana: e.target.value })}
                            className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                            placeholder="例: さとう たろう"
                        />
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">生年月日</label>
                        <input
                            type="date"
                            value={editingWorker.birthDate || ''}
                            onChange={(e) => setEditingWorker({ ...editingWorker, birthDate: e.target.value })}
                            className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">入社日</label>
                        <input
                            type="date"
                            value={editingWorker.hireDate || ''}
                            onChange={(e) => setEditingWorker({ ...editingWorker, hireDate: e.target.value })}
                            className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                        />
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">退社日</label>
                        <input
                            type="date"
                            value={editingWorker.resignation_date || ''}
                            onChange={(e) => setEditingWorker({ ...editingWorker, resignation_date: e.target.value })}
                            className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-500 mb-1">属性</label>
                        <select
                            value={editingWorker.worker_type || WORKER_TYPE.WORKER}
                            onChange={(e) => setEditingWorker({ ...editingWorker, worker_type: e.target.value })}
                            className="w-full border-2 border-slate-200 p-2.5 rounded-lg font-bold text-sm text-slate-700 outline-none focus:border-blue-500"
                        >
                            {WORKER_TYPE_LIST.map(t => (
                                <option key={t} value={t}>{t}</option>
                            ))}
                        </select>
                        <p className="text-[11px] text-slate-400 mt-1">「事務」は配置表・日報の選択肢に表示されません</p>
                    </div>
                </div>

                {!editingWorker.subcontractor_id && (
                    <fieldset className="mb-4 rounded-lg border border-slate-200 p-4">
                        <legend className="px-1 text-xs font-bold text-slate-500">雇用（有給の日数の計算に使います）</legend>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div>
                                <label htmlFor="worker-employment-type" className="block text-xs font-bold text-slate-500 mb-1">
                                    雇用区分{!editingWorker.id && <span className="text-red-500"> *</span>}
                                </label>
                                <select
                                    id="worker-employment-type"
                                    value={editingWorker.employment_type || ''}
                                    onChange={(e) => {
                                        const employmentType = e.target.value || null;
                                        // 役員になった／役員でなくなったときだけ「有給の対象」を既定値にする（手で決めた値を黙って上書きしない）
                                        const crossesOfficer = (employmentType === EMPLOYMENT_TYPE.OFFICER)
                                            !== (editingWorker.employment_type === EMPLOYMENT_TYPE.OFFICER);
                                        setEditingWorker({
                                            ...editingWorker,
                                            employment_type: employmentType,
                                            ...(crossesOfficer ? { paid_leave_eligible: defaultPaidLeaveEligible(employmentType) } : {}),
                                        });
                                    }}
                                    className="w-full border-2 border-slate-200 p-2.5 rounded-lg font-bold text-sm text-slate-700 outline-none focus:border-blue-500"
                                >
                                    <option value="">未設定</option>
                                    {EMPLOYMENT_TYPE_LIST.map(t => (
                                        <option key={t} value={t}>{EMPLOYMENT_TYPE_LABEL[t]}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label htmlFor="worker-weekly-days" className="block text-xs font-bold text-slate-500 mb-1">
                                    週の所定労働日数{editingWorker.employment_type === EMPLOYMENT_TYPE.PART_TIME && <span className="text-red-500"> *</span>}
                                </label>
                                <input
                                    id="worker-weekly-days"
                                    type="number"
                                    min="0"
                                    max="7"
                                    step="0.5"
                                    value={editingWorker.weekly_work_days ?? ''}
                                    onChange={(e) => setEditingWorker({ ...editingWorker, weekly_work_days: e.target.value })}
                                    className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                                    placeholder="例: 5"
                                />
                            </div>
                            <div>
                                <label htmlFor="worker-weekly-hours" className="block text-xs font-bold text-slate-500 mb-1">週の所定労働時間</label>
                                <input
                                    id="worker-weekly-hours"
                                    type="number"
                                    min="0"
                                    max="168"
                                    step="0.5"
                                    value={editingWorker.weekly_work_hours ?? ''}
                                    onChange={(e) => setEditingWorker({ ...editingWorker, weekly_work_hours: e.target.value })}
                                    className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                                    placeholder="例: 40"
                                />
                            </div>
                        </div>
                        <div className="mt-3">
                            <label htmlFor="worker-department" className="block text-xs font-bold text-slate-500 mb-1">所属部署（有給などの承認者が決まります）</label>
                            <select
                                id="worker-department"
                                value={editingWorker.department_id ?? ''}
                                onChange={(e) => setEditingWorker({ ...editingWorker, department_id: e.target.value ? Number(e.target.value) : null, department_changed: true })}
                                className="w-full md:w-1/2 border-2 border-slate-200 p-2.5 rounded-lg font-bold text-sm text-slate-700 outline-none focus:border-blue-500"
                            >
                                <option value="">所属なし</option>
                                {departmentOptions.map(d => (
                                    <option key={d.id} value={d.id}>{'　'.repeat(d.depth)}{d.name}{d.is_active ? '' : '（廃止）'}</option>
                                ))}
                            </select>
                        </div>
                        <div className="flex flex-wrap gap-6 mt-3">
                            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={editingWorker.paid_leave_eligible !== false}
                                    onChange={(e) => setEditingWorker({ ...editingWorker, paid_leave_eligible: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                                />
                                <span className="text-sm font-bold text-slate-600">有給の対象</span>
                            </label>
                            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={editingWorker.on_leave_of_absence === true}
                                    onChange={(e) => setEditingWorker({ ...editingWorker, on_leave_of_absence: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                                />
                                <span className="text-sm font-bold text-slate-600">休職中</span>
                            </label>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-2">
                            パートで週4日以下かつ週30時間未満の人は、有給が比例付与になります。役員は既定で有給の対象外です。
                        </p>
                    </fieldset>
                )}

                <div className="mb-4">
                    <label className="block text-xs font-bold text-slate-500 mb-1">連絡先 (電話番号等)</label>
                    <input
                        type="text"
                        value={editingWorker.contactInfo || ''}
                        onChange={(e) => setEditingWorker({ ...editingWorker, contactInfo: e.target.value })}
                        className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                        placeholder="例: 090-1234-5678"
                    />
                </div>

                <div className="mb-4">
                    <label className="block text-xs font-bold text-slate-500 mb-1">住所</label>
                    <input
                        type="text"
                        value={editingWorker.address || ''}
                        onChange={(e) => setEditingWorker({ ...editingWorker, address: e.target.value })}
                        className="w-full border border-slate-200 p-2.5 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500"
                        placeholder="例: 岩手県..."
                    />
                </div>

                <div className="mb-6">
                    <label className="block text-xs font-bold text-slate-500 mb-1">CPDS番号</label>
                    <input
                        type="text"
                        value={editingWorker.cpdsNumber || ''}
                        onChange={(e) => setEditingWorker({ ...editingWorker, cpdsNumber: e.target.value })}
                        className="w-full border border-slate-200 p-2.5 rounded-lg text-sm font-mono text-slate-700 outline-none focus:border-blue-500"
                        placeholder="例: 12345678901234"
                    />
                </div>

                <div className="flex gap-3 justify-end pt-4 border-t border-slate-100">
                    <button
                        onClick={onClose}
                        className="px-5 py-2.5 rounded-lg font-bold text-slate-500 bg-slate-100 hover:bg-slate-200 transition"
                    >キャンセル</button>
                    <button
                        onClick={onSave}
                        className="px-5 py-2.5 rounded-lg font-bold text-white bg-blue-600 hover:bg-blue-700 transition"
                    >
                        保存する
                    </button>
                </div>
            </div>
        </div>
    );
};

export default WorkerEditModal;
