import React, { useRef, useState } from 'react';
import { Settings, Loader2, Upload, Trash, PlusCircle, Trash2, Clipboard, Table as TableIcon, PauseCircle, X, GripVertical } from 'lucide-react';
import { DEFAULT_COLORS, PROJECT_STATUS, PROJECT_STATUS_LIST } from '../../utils/constants';
import { useProjectSuspensions } from '../../hooks/useProjectSuspensions';
import { useToast } from '../Toast';
import DashboardTab from './DashboardTab';
import InputTab from './InputTab';
import ContractAmountField from './ContractAmountField';
import CustomerCombobox from '../../estimate-editor/CustomerCombobox';
import EarlyOvertimeConditions from './EarlyOvertimeConditions';
import SiteManagerFields from './SiteManagerFields';
import { getSiteManagerIds } from '../../utils/siteManagers';

const MasterTab = ({
    activeProject,
    isLoading,
    removeProject,
    updateLayer,
    handleSiteNameBlur,
    handleProjectStatusChange,
    handleForemanChange,
    handleSiteManagersChange,
    handleProjectDateChange,
    workers,
    customers = [],
    onCreateCustomer,
    updateMasterItemLocal,
    saveMasterItemDB,
    reorderMasterItems,
    removeMasterItem,
    addMasterItem,
    HOURLY_WAGE,
    // Props for DashboardTab
    summaryData,
    saveProgressDB,
    handleExportToExcel,
    // Props for InputTab
    addRecord,
    updateRecordField,
    removeRecord,
    focusedWorkerRow,
    setFocusedWorkerRow,
    addSubcontractorRecord,
    updateSubcontractorRecordField,
    removeSubcontractorRecord,
    subcontractorOps,
}) => {
    const [subActiveTab, setSubActiveTab] = useState('settings');
    // 工事コードの保存前の値（重複などで保存できなかったら、欄をこの値に戻す）
    const savedProjectCodeRef = useRef(null);
    // 現場管理者に入っている人は、担当職長に選べない（兼任不可）
    const siteManagerIds = getSiteManagerIds(activeProject);
    const { showToast } = useToast();
    const { suspensions, addSuspension: createSuspension, removeSuspension: deleteSuspension } = useProjectSuspensions(activeProject?.id);
    const [newSuspension, setNewSuspension] = useState({ start_date: '', end_date: '', reason: '' });

    // ドラッグ＆ドロップ関連の状態
    const [draggedIndex, setDraggedIndex] = useState(null);
    const [dragOverIndex, setDragOverIndex] = useState(null);

    const handleDragStart = (e, index) => {
        setDraggedIndex(index);
        e.dataTransfer.effectAllowed = 'move';
    };

    const handleDragOver = (e, index) => {
        e.preventDefault();
        if (draggedIndex === null || draggedIndex === index) return;
        if (dragOverIndex !== index) {
            setDragOverIndex(index);
        }
    };

    const handleDragLeave = () => {
        setDragOverIndex(null);
    };

    const handleDrop = (e, targetIndex) => {
        e.preventDefault();
        setDragOverIndex(null);
        if (draggedIndex === null || draggedIndex === targetIndex) return;

        const newMasterData = [...activeProject.masterData];
        const draggedItem = newMasterData[draggedIndex];
        // 移動元から削除し、移動先に挿入
        newMasterData.splice(draggedIndex, 1);
        newMasterData.splice(targetIndex, 0, draggedItem);

        reorderMasterItems(newMasterData);
        setDraggedIndex(null);
    };

    const handleDragEnd = () => {
        setDraggedIndex(null);
        setDragOverIndex(null);
    };

    // 休工期間の追加
    const addSuspension = async () => {
        if (!newSuspension.start_date || !newSuspension.end_date) {
            showToast('開始日と終了日を入力してください', 'error');
            return;
        }
        if (newSuspension.start_date > newSuspension.end_date) {
            showToast('終了日は開始日以降にしてください', 'error');
            return;
        }
        try {
            await createSuspension(newSuspension);
            showToast('休工期間を追加しました', 'success');
            setNewSuspension({ start_date: '', end_date: '', reason: '' });
        } catch (e) {
            console.error('休工期間の追加エラー:', e);
            showToast('休工期間の追加に失敗しました', 'error');
        }
    };

    // 休工期間の削除
    const removeSuspension = async (id) => {
        try {
            await deleteSuspension(id);
            showToast('休工期間を削除しました', 'success');
        } catch (e) {
            console.error('休工期間の削除エラー:', e);
            showToast('削除に失敗しました', 'error');
        }
    };

    return (
        <div className="flex flex-col h-full bg-slate-50">
            {/* サブナビゲーション */}
            <div className="bg-white border-b border-slate-200 px-6 py-2 flex gap-4 shadow-sm z-10 sticky top-0">
                {[
                    { key: 'settings', label: '工事基本設定', Icon: Settings },
                    { key: 'summary', label: '管理シート', Icon: TableIcon },
                    { key: 'input', label: '実績入力', Icon: Clipboard },
                ].map(({ key, label, Icon }) => (
                    <button
                        key={key}
                        onClick={() => setSubActiveTab(key)}
                        className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold transition-all ${
                            subActiveTab === key
                                ? 'bg-blue-50 text-blue-600 shadow-sm'
                                : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                        }`}
                    >
                        <Icon size={18} />
                        {label}
                    </button>
                ))}
            </div>

            <div className={`flex-1 overflow-auto ${isLoading ? 'opacity-50 pointer-events-none' : ''}`}>
                {subActiveTab === 'settings' && (
                    <div className="p-6">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                            <h2 className="text-lg font-bold flex items-center gap-2 text-slate-700"><Settings size={20} /> 見積仕様・目標工数設定</h2>
                            <div className="flex flex-wrap items-center gap-2">
                                <button onClick={() => removeProject(activeProject.id)} className="text-red-500 bg-red-50 px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-2 hover:bg-red-100 transition border border-red-200">
                                    <Trash size={16} /> 現場を削除
                                </button>
                            </div>
                        </div>
                        <div className="mb-6 bg-blue-50 p-6 rounded-xl border-2 border-blue-100 shadow-inner">
                            <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">管理現場名</label>
                            <input
                                type="text"
                                value={activeProject.siteName}
                                onChange={(e) => updateLayer(p => ({ siteName: e.target.value }))}
                                onBlur={(e) => handleSiteNameBlur(activeProject.id, e.target.value)}
                                className="w-full bg-white p-3 rounded-lg border-2 border-blue-200 font-bold text-xl outline-none focus:border-blue-500 mb-4"
                            />
                            <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">工事短縮名</label>
                            <input
                                type="text"
                                value={activeProject.short_name || ''}
                                onChange={(e) => updateLayer(p => ({ short_name: e.target.value }))}
                                onBlur={(e) => handleProjectDateChange(activeProject.id, 'short_name', e.target.value.trim() || null)}
                                placeholder="配置表の作業員行に表示（未入力時は管理現場名）"
                                className="w-full bg-white p-2 rounded-lg border-2 border-blue-200 font-bold outline-none focus:border-blue-500 mb-4"
                            />
                            <label htmlFor="project-code-input" className="text-xs font-bold text-blue-600 block mb-2 uppercase">工事コード</label>
                            <input
                                id="project-code-input"
                                type="text"
                                value={activeProject.project_code || ''}
                                onFocus={() => { savedProjectCodeRef.current = activeProject.project_code || ''; }}
                                onChange={(e) => updateLayer(p => ({ project_code: e.target.value }))}
                                onBlur={async (e) => {
                                    const saved = savedProjectCodeRef.current ?? '';
                                    const next = e.target.value.trim();
                                    if (next === saved) return;
                                    const ok = await handleProjectDateChange(activeProject.id, 'project_code', next || null, '工事コードの保存');
                                    // 失敗したら（ほかの現場で使われている など）欄を保存前の値に戻す。
                                    // updateLayer は入力のたびに値を書き換えているので、handleProjectDateChange の巻き戻しでは戻らない。
                                    // このとき描画された updateLayer は、そのとき開いていた現場を書き換える
                                    if (ok === false) updateLayer(() => ({ project_code: saved }));
                                }}
                                placeholder="元のシステムの工事CD（例: 4-006000）。仕入先台帳の行がこの現場に紐付きます"
                                className="w-full bg-white p-2 rounded-lg border-2 border-blue-200 font-bold outline-none focus:border-blue-500 mb-4"
                            />
                            <ContractAmountField key={activeProject.id} project={activeProject} saveProjectField={handleProjectDateChange} />
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                                <div>
                                    <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">現場ステータス</label>
                                    <select
                                        value={activeProject.status || PROJECT_STATUS.ESTIMATE}
                                        onChange={(e) => handleProjectStatusChange(activeProject.id, e.target.value)}
                                        className="w-full bg-white p-3 rounded-lg border-2 border-blue-200 font-bold text-lg outline-none focus:border-blue-500"
                                    >
                                        {PROJECT_STATUS_LIST.map(s => (
                                            <option key={s} value={s}>{s}</option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">担当職長</label>
                                    <select
                                        value={activeProject.foreman_worker_id || ''}
                                        onChange={(e) => handleForemanChange(activeProject.id, e.target.value)}
                                        className="w-full bg-white p-3 rounded-lg border-2 border-blue-200 font-bold text-lg outline-none focus:border-blue-500"
                                    >
                                        <option value="">(未設定）</option>
                                        {workers.filter(w => !w.resignation_date).map(w => (
                                            <option key={w.id} value={w.id} disabled={siteManagerIds.includes(Number(w.id))}>
                                                {w.name}{siteManagerIds.includes(Number(w.id)) ? '（現場管理者）' : ''}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            {handleSiteManagersChange && (
                                <SiteManagerFields
                                    project={activeProject}
                                    workers={workers}
                                    onChange={handleSiteManagersChange}
                                />
                            )}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                                <div>
                                    <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">顧客名</label>
                                    <div className="flex items-center gap-2">
                                        <div className="flex-1 min-w-0">
                                            <CustomerCombobox
                                                customers={customers}
                                                value={activeProject.customerId ?? ''}
                                                onChange={(v) => handleProjectDateChange(activeProject.id, 'customerId', v ? Number(v) : null)}
                                                onCreateCustomer={async (name) => {
                                                    const created = await onCreateCustomer?.(name);
                                                    if (created) handleProjectDateChange(activeProject.id, 'customerId', created.id);
                                                    return created;
                                                }}
                                                buttonClassName="p-3 rounded-lg border-2 border-blue-200 font-bold text-lg outline-none focus:border-blue-500"
                                            />
                                        </div>
                                        {activeProject.customerId && (
                                            <button
                                                type="button"
                                                onClick={() => handleProjectDateChange(activeProject.id, 'customerId', null)}
                                                aria-label="顧客の選択を解除"
                                                title="顧客の選択を解除"
                                                className="p-2 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition shrink-0"
                                            >
                                                <X size={18} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-end pb-3">
                                    <label className="flex items-center gap-2 cursor-pointer group">
                                        <input
                                            type="checkbox"
                                            checked={activeProject.is_prime_contractor || false}
                                            onChange={(e) => handleProjectDateChange(activeProject.id, 'is_prime_contractor', e.target.checked)}
                                            className="w-5 h-5 rounded border-2 border-blue-200 text-blue-600 focus:ring-blue-500 transition cursor-pointer"
                                        />
                                        <span className="text-sm font-bold text-slate-700 group-hover:text-blue-600 transition">元請</span>
                                    </label>
                                </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">工期 開始日</label>
                                    <input
                                        type="date"
                                        value={activeProject.startDate || ''}
                                        onChange={(e) => {
                                            handleProjectDateChange(activeProject.id, 'startDate', e.target.value || null);
                                        }}
                                        className="w-full bg-white p-3 rounded-lg border-2 border-blue-200 font-bold text-lg outline-none focus:border-blue-500"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-blue-600 block mb-2 uppercase">工期 終了日</label>
                                    <input
                                        type="date"
                                        value={activeProject.endDate || ''}
                                        onChange={(e) => {
                                            handleProjectDateChange(activeProject.id, 'endDate', e.target.value || null);
                                        }}
                                        className="w-full bg-white p-3 rounded-lg border-2 border-blue-200 font-bold text-lg outline-none focus:border-blue-500"
                                    />
                                </div>
                            </div>

                            <EarlyOvertimeConditions
                                project={activeProject}
                                updateLayer={updateLayer}
                                saveProjectField={handleProjectDateChange}
                            />

                            {/* 休工期間セクション */}
                            <div className="mt-6 pt-4 border-t-2 border-blue-100">
                                <h3 className="text-xs font-bold text-orange-600 mb-3 uppercase flex items-center gap-1.5">
                                    <PauseCircle size={14} /> 休工期間
                                </h3>
                                {suspensions.length > 0 && (
                                    <div className="space-y-2 mb-4">
                                        {suspensions.map(s => (
                                            <div key={s.id} className="flex items-center gap-3 bg-orange-50 p-3 rounded-lg border border-orange-200">
                                                <div className="flex-1 flex items-center gap-2 text-sm font-bold text-orange-800">
                                                    <span>{s.start_date?.replace(/-/g, '/')}</span>
                                                    <span className="text-orange-400">〜</span>
                                                    <span>{s.end_date?.replace(/-/g, '/')}</span>
                                                    {s.reason && <span className="text-xs text-orange-500 font-normal ml-2">({s.reason})</span>}
                                                </div>
                                                <button
                                                    onClick={() => removeSuspension(s.id)}
                                                    className="p-1 text-orange-300 hover:text-red-500 hover:bg-red-50 rounded transition"
                                                    aria-label="この休工期間を削除"
                                                    title="この休工期間を削除"
                                                >
                                                    <X size={16} />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                <div className="flex items-end gap-3">
                                    <div>
                                        <label className="text-[10px] font-bold text-orange-500 block mb-1">開始日</label>
                                        <input
                                            type="date"
                                            value={newSuspension.start_date}
                                            onChange={(e) => setNewSuspension(prev => ({ ...prev, start_date: e.target.value }))}
                                            className="bg-white p-2 rounded-lg border-2 border-orange-200 text-sm font-bold outline-none focus:border-orange-400"
                                        />
                                    </div>
                                    <div>
                                        <label className="text-[10px] font-bold text-orange-500 block mb-1">終了日</label>
                                        <input
                                            type="date"
                                            value={newSuspension.end_date}
                                            onChange={(e) => setNewSuspension(prev => ({ ...prev, end_date: e.target.value }))}
                                            className="bg-white p-2 rounded-lg border-2 border-orange-200 text-sm font-bold outline-none focus:border-orange-400"
                                        />
                                    </div>
                                    <div className="flex-1">
                                        <label className="text-[10px] font-bold text-orange-500 block mb-1">理由（任意）</label>
                                        <input
                                            type="text"
                                            value={newSuspension.reason}
                                            onChange={(e) => setNewSuspension(prev => ({ ...prev, reason: e.target.value }))}
                                            placeholder="例: 他現場対応"
                                            className="w-full bg-white p-2 rounded-lg border-2 border-orange-200 text-sm outline-none focus:border-orange-400"
                                        />
                                    </div>
                                    <button
                                        onClick={addSuspension}
                                        className="px-4 py-2 bg-orange-500 text-white rounded-lg font-bold text-sm hover:bg-orange-600 transition flex items-center gap-1 whitespace-nowrap"
                                    >
                                        <PlusCircle size={14} /> 追加
                                    </button>
                                </div>
                            </div>
                        </div>
                        <div className="grid lg:grid-cols-3 gap-8">
                            <div className="lg:col-span-2 space-y-3">
                                <h3 className="text-sm font-bold text-slate-500 mb-2 uppercase">仕様項目ごとの目標設定</h3>
                                {activeProject.masterData.map((m, index) => (
                                    <div
                                        key={m.id}
                                        onDragOver={(e) => handleDragOver(e, index)}
                                        onDragLeave={handleDragLeave}
                                        onDrop={(e) => handleDrop(e, index)}
                                        className={`flex items-center gap-4 bg-white p-4 rounded-xl border border-slate-200 shadow-sm hover:border-blue-300 transition ${
                                            draggedIndex === index ? 'opacity-40 border-dashed border-blue-400 bg-blue-50/30' : ''
                                        } ${
                                            dragOverIndex === index ? 'border-t-2 border-t-blue-500 shadow-md transform translate-y-1' : ''
                                        }`}
                                    >
                                        {/* ドラッグハンドル */}
                                        <div
                                            draggable
                                            onDragStart={(e) => handleDragStart(e, index)}
                                            onDragEnd={handleDragEnd}
                                            role="button"
                                            aria-label="ドラッグして順序を入れ替え"
                                            className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-600 p-1 flex items-center justify-center rounded transition animate-pulse-on-hover"
                                            title="ドラッグして順序を入れ替え"
                                        >
                                            <GripVertical size={18} />
                                        </div>

                                        <div className="flex-1">
                                            <label className="text-[9px] font-bold text-slate-400 block mb-1 uppercase tracking-tighter">作業項目 (仕様)</label>
                                            <input
                                                type="text" value={m.task}
                                                className="w-full font-bold text-sm outline-none border-b border-transparent focus:border-blue-300"
                                                onChange={(e) => updateMasterItemLocal(m.id, 'task', e.target.value)}
                                                onBlur={() => saveMasterItemDB(m.id, { name: m.task })}
                                            />
                                        </div>
                                        <div className="w-28 text-right">
                                            <label className="text-[9px] font-bold text-slate-400 block mb-1 uppercase text-right tracking-tighter">見積金額</label>
                                            <div className="flex items-center gap-1 justify-end font-mono font-bold">
                                                <span className="text-slate-400 text-xs">¥</span><input
                                                    type="number" min="0" value={m.estimatedAmount || 0}
                                                    className="w-full text-right outline-none bg-slate-50 rounded px-1"
                                                    onChange={(e) => {
                                                        const newEst = Number(e.target.value);
                                                        const newTarget = Math.round(newEst / HOURLY_WAGE);
                                                        updateLayer(p => ({
                                                            masterData: p.masterData.map(item => item.id === m.id ? { ...item, estimatedAmount: newEst, target: newTarget } : item)
                                                        }));
                                                    }}
                                                    onBlur={() => saveMasterItemDB(m.id, { estimated_amount: m.estimatedAmount || 0, target_hours: m.target })}
                                                />
                                            </div>
                                        </div>
                                        <div className="w-24 text-right">
                                            <label className="text-[9px] font-bold text-slate-400 block mb-1 uppercase text-right tracking-tighter">目標時間</label>
                                            <div className="flex items-center gap-1 justify-end font-mono font-bold">
                                                <input
                                                    type="number" value={m.target}
                                                    className="w-full text-right outline-none bg-slate-50 rounded px-1 cursor-not-allowed opacity-70"
                                                    readOnly
                                                    title="見積金額から自動計算されます"
                                                /><span>h</span>
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => removeMasterItem(m.id)}
                                            className="p-2 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition"
                                            aria-label="この項目を削除"
                                            title="この項目を削除"
                                        >
                                            <Trash2 size={18} />
                                        </button>
                                    </div>
                                ))}

                                <button
                                    onClick={addMasterItem}
                                    className="w-full py-4 border-2 border-dashed border-slate-300 rounded-xl text-slate-500 font-bold hover:bg-slate-50 hover:border-blue-400 hover:text-blue-600 transition flex justify-center items-center gap-2 mt-4"
                                >
                                    <PlusCircle size={20} /> 新しい作業項目を追加
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {subActiveTab === 'summary' && (
                    <DashboardTab
                        activeProject={activeProject}
                        summaryData={summaryData}
                        updateLayer={updateLayer}
                        saveProgressDB={saveProgressDB}
                        handleExportToExcel={handleExportToExcel}
                        isLoading={isLoading}
                        setActiveTab={setSubActiveTab}
                    />
                )}

                {subActiveTab === 'input' && (
                    <InputTab
                        activeProject={activeProject}
                        isLoading={isLoading}
                        addRecord={addRecord}
                        updateRecordField={updateRecordField}
                        removeRecord={removeRecord}
                        workers={workers}
                        focusedWorkerRow={focusedWorkerRow}
                        setFocusedWorkerRow={setFocusedWorkerRow}
                        addSubcontractorRecord={addSubcontractorRecord}
                        updateSubcontractorRecordField={updateSubcontractorRecordField}
                        removeSubcontractorRecord={removeSubcontractorRecord}
                        subcontractorOps={subcontractorOps}
                    />
                )}
            </div>

        </div>
    );
};

export default React.memo(MasterTab);
