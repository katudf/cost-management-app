import React, { useState, useMemo, useEffect } from 'react';
import { Users, Settings, Plus, Calendar, User, ChevronRight, FileText, KeyRound } from 'lucide-react';
import { useWorkerLogins } from '../../hooks/useWorkerLogins';
import WorkerLoginDialogs from './settings/WorkerLoginDialogs';
import { calculateAge } from '../../utils/dateUtils';
import { WORKER_TYPE, EMPLOYMENT_TYPE_LABEL } from '../../utils/constants';
import WorkerDetailsModal from '../WorkerDetailsModal';
import { loadChunk } from '../../utils/chunkLoad';
import { openPdfPreviewWindow, showPdfPreviewError } from '../../utils/pdfPreviewWindow';
import { errorReason } from '../../utils/errorMessage';

const WorkersTab = ({
    isLoading,
    workers,
    addWorker,
    handleWorkerReorder,
    openEditWorkerModal,
    removeWorker,
    toggleWorkerAssignmentVisibility,
    toggleWorkerDailyReportExclusion,
    showToast,
    // ログインIDの管理（admin / system_admin だけ。docs/specs/worker-login.md §4.4）
    canManageLogins = false,
    isSystemAdmin = false,
    markWorkerLoginLinked,
}) => {
    const workerLogins = useWorkerLogins();
    const { loginMap, refetchLogins } = workerLogins;
    const [loginTarget, setLoginTarget] = useState(null);
    useEffect(() => {
        if (canManageLogins) refetchLogins();
    }, [canManageLogins, refetchLogins, workers.length]);
    const [selectedWorkerForDetails, setSelectedWorkerForDetails] = useState(null);
    const [showResigned, setShowResigned] = useState(false);
    const [isExporting, setIsExporting] = useState(false);

    const filteredWorkers = useMemo(() => {
        if (showResigned) return workers;
        return (workers || []).filter(w => !w.resignation_date);
    }, [workers, showResigned]);

    const handleExportCertifications = async () => {
        if (isExporting) return;
        if (!filteredWorkers || filteredWorkers.length === 0) {
            showToast?.('出力対象の作業員がいません。', 'error');
            return;
        }
        setIsExporting(true);
        try {
            // クリック直後に窓を確保してから PDF の部品を読み込む（ポップアップブロック回避）
            const previewWindow = openPdfPreviewWindow('保有資格一覧を生成中...');
            try {
                const { downloadWorkerCertificationsPDF } = await loadChunk(() => import('../../WorkerCertificationsPDF'));
                await downloadWorkerCertificationsPDF(filteredWorkers, undefined, previewWindow);
            } catch (err) {
                showPdfPreviewError(previewWindow, errorReason(err));
                throw err;
            }
        } catch (e) {
            console.error('保有資格一覧のPDF出力に失敗しました:', e);
            showToast?.(errorReason(e, '保有資格一覧のPDF出力に失敗しました。'), 'error');
        } finally {
            setIsExporting(false);
        }
    };

    return (
        <div className={`p-6 bg-slate-50 min-h-[500px] ${isLoading ? 'opacity-50 pointer-events-none' : ''}`}>
            {loginTarget && (
                <WorkerLoginDialogs
                    worker={loginTarget}
                    login={loginMap.get(loginTarget.id) || null}
                    loginMap={loginMap}
                    isSystemAdmin={isSystemAdmin}
                    workerLogins={workerLogins}
                    onLinkedChange={(id, linked) => markWorkerLoginLinked?.(id, linked)}
                    onClose={() => setLoginTarget(null)}
                />
            )}
            <WorkerDetailsModal 
                isOpen={!!selectedWorkerForDetails}
                worker={workers.find(w => w.id === selectedWorkerForDetails)}
                onClose={() => setSelectedWorkerForDetails(null)}
                onEdit={openEditWorkerModal}
                onDelete={removeWorker}
            />
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2"><Users className="text-blue-600" /> 従業員管理・稼働確認</h2>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                    <button
                        onClick={handleExportCertifications}
                        disabled={isExporting}
                        aria-label="保有資格一覧をPDF出力"
                        title="表示中の作業員の保有資格一覧をPDFで出力します"
                        className="text-white bg-emerald-600 px-4 py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 hover:bg-emerald-700 transition disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
                    >
                        <FileText size={16} /> {isExporting ? '出力中...' : '保有資格一覧をPDF出力'}
                    </button>
                    <div className="bg-white px-4 py-2 rounded-lg border border-slate-200 shadow-sm flex items-center gap-2">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={showResigned}
                                onChange={(e) => setShowResigned(e.target.checked)}
                                className="w-4 h-4 rounded accent-blue-600"
                            />
                            <span className="text-sm font-bold text-slate-600">退社済み社員を表示</span>
                        </label>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-6">
                {/* マスター管理（名簿・順番） */}
                <div className="bg-white rounded-xl border object-contain border-slate-200 shadow-sm p-4 h-fit">
                    <div className="flex justify-between items-center mb-4 pb-2 border-b border-slate-100">
                        <h3 className="font-bold text-slate-700 flex items-center gap-2">
                            <Settings size={18} className="text-slate-400" />
                            従業員マスター設定
                        </h3>
                        <button
                            onClick={addWorker}
                            className="text-white bg-blue-600 px-3 py-1.5 rounded text-sm font-bold flex items-center gap-1 hover:bg-blue-700 transition"
                        >
                            <Plus size={16} /> 追加する
                        </button>
                    </div>
                    <div className="space-y-2">
                        {filteredWorkers.map((worker, idx) => {
                            const isResigned = !!worker.resignation_date;
                            return (
                            <div
                                key={worker.id}
                                className={`flex flex-col sm:flex-row items-center justify-between p-3 border rounded-lg transition group gap-2 cursor-grab active:cursor-grabbing ${isResigned ? 'bg-rose-50 border-rose-200 hover:border-rose-300 hover:bg-rose-100/60' : 'bg-slate-50 border-slate-200 hover:border-blue-300 hover:bg-white'}`}
                                draggable={true}
                                onDragStart={(e) => {
                                    e.dataTransfer.setData('workerid', worker.id.toString());
                                    e.dataTransfer.effectAllowed = 'copyMove';
                                }}
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = 'move';
                                    e.currentTarget.classList.add('bg-slate-200');
                                }}
                                onDragLeave={(e) => {
                                    e.currentTarget.classList.remove('bg-slate-200');
                                }}
                                onDrop={(e) => {
                                    e.preventDefault();
                                    e.currentTarget.classList.remove('bg-slate-200');
                                    const draggedWorkerId = e.dataTransfer.getData('workerid');
                                    if (draggedWorkerId) {
                                        handleWorkerReorder(parseInt(draggedWorkerId, 10), worker.id);
                                    }
                                }}
                                onClick={() => setSelectedWorkerForDetails(worker.id)}
                            >
                                <div className="flex items-center gap-3 w-full sm:w-auto">
                                    <span className="text-xs text-slate-400 font-mono w-4">{idx + 1}</span>
                                    <div className="flex flex-col min-w-[150px]">
                                        <span className="text-[10px] text-slate-400 font-bold">{worker.kana || 'フリガナ未設定'}</span>
                                        <span className={`font-bold text-lg transition ${isResigned ? 'text-rose-800 group-hover:text-rose-900' : 'text-slate-800 group-hover:text-blue-700'}`}>{worker.name}</span>
                                    </div>
                                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${worker.worker_type === WORKER_TYPE.OFFICE ? 'bg-purple-100 text-purple-700' : worker.worker_type === WORKER_TYPE.MANAGER ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                                        {worker.worker_type || WORKER_TYPE.WORKER}
                                    </span>
                                    {!worker.subcontractor_id && (
                                        worker.employment_type ? (
                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                                                {EMPLOYMENT_TYPE_LABEL[worker.employment_type] || worker.employment_type}
                                                {worker.on_leave_of_absence && '・休職中'}
                                            </span>
                                        ) : (
                                            <span
                                                className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200"
                                                title="編集画面で雇用区分を入れてください（有給の日数の計算に使います）"
                                            >
                                                雇用区分 未設定
                                            </span>
                                        )
                                    )}
                                    {isResigned && (
                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-200 text-rose-800">
                                            退社済み
                                        </span>
                                    )}
                                    <div className="flex flex-col text-sm text-slate-600 ml-4 hidden md:flex">
                                        <div className="flex items-center gap-1"><Calendar size={14} className="text-slate-400" /> {worker.birthDate ? `${calculateAge(worker.birthDate)}歳` : '年齢未定'}</div>
                                    </div>
                                    <div className="flex flex-col text-sm text-slate-600 ml-4 hidden lg:flex">
                                        <span className="text-xs text-slate-500">{worker.contactInfo || '連絡先未設定'}</span>
                                    </div>
                                </div>
                                <div className="flex items-center gap-3 mt-2 sm:mt-0">
                                {canManageLogins && (() => {
                                    const login = loginMap.get(worker.id);
                                    return (
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); setLoginTarget(worker); }}
                                            draggable={true}
                                            onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                            aria-label={`${worker.name}のログイン`}
                                            title="ログインIDの発行・リセット"
                                            className="flex items-center gap-1.5 bg-white px-2 py-1 rounded border border-slate-200 hover:border-blue-300 text-xs font-bold"
                                        >
                                            <KeyRound size={14} className={login ? 'text-blue-600' : 'text-slate-400'} />
                                            {login
                                                ? <span className="font-mono text-slate-700">{login.login_id}{login.banned && <span className="ml-1 font-sans text-rose-600">停止中</span>}</span>
                                                : <span className="text-slate-400">ID未発行</span>}
                                        </button>
                                    );
                                })()}
                                <label
                                    className="flex items-center gap-1.5 cursor-pointer select-none bg-white px-2 py-1 rounded border border-slate-200 hover:border-blue-300"
                                    title="チェックを外すと配置表・工程表閲覧に表示されません"
                                    onClick={(e) => e.stopPropagation()}
                                    draggable={true}
                                    onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                >
                                    <input
                                        type="checkbox"
                                        checked={worker.show_in_assignment !== false}
                                        onChange={(e) => toggleWorkerAssignmentVisibility(worker.id, e.target.checked)}
                                        className="w-4 h-4 rounded accent-blue-600"
                                    />
                                    <span className="text-xs font-bold text-slate-600">配置表に表示</span>
                                </label>
                                <label
                                    className="flex items-center gap-1.5 cursor-pointer select-none bg-white px-2 py-1 rounded border border-slate-200 hover:border-blue-300"
                                    title="チェックすると日報出力の一覧と日報の未提出者に表示されません（役員など日報を付けない人向け）"
                                    onClick={(e) => e.stopPropagation()}
                                    draggable={true}
                                    onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                >
                                    <input
                                        type="checkbox"
                                        checked={!!worker.exclude_from_daily_report}
                                        onChange={(e) => toggleWorkerDailyReportExclusion(worker.id, e.target.checked)}
                                        className="w-4 h-4 rounded accent-blue-600"
                                    />
                                    <span className="text-xs font-bold text-slate-600">日報を出さない</span>
                                </label>
                                <div className="flex items-center text-slate-400 opacity-60 mr-2 group-hover:opacity-100 group-hover:text-blue-500 transition">
                                    <span className="text-xs font-bold mr-1 hidden sm:inline">詳細</span>
                                    <ChevronRight size={18} />
                                </div>
                                </div>
                            </div>
                            );
                        })}
                        {filteredWorkers.length === 0 && (
                            <div className="text-center py-8 text-slate-400 font-bold text-sm">作業員が登録されていません</div>
                        )}
                    </div>
                    <p className="text-xs text-slate-500 mt-4 leading-relaxed">
                        ※ここでの表示順（上から順）が、作業員アプリ（スマホ側）のログイン画面や実績入力時のリストの順番になります。<br />
                        ※「配置表に表示」のチェックを外した従業員は、配置表および工程表閲覧に表示されません（従業員の属性に関係なく、このチェックで判定します）。<br />
                        ※「日報を出さない」にチェックした従業員（役員など）は、日報出力の一覧と日報の未提出者に表示されません。
                    </p>
                </div>

            </div>
        </div>
    );
};

export default React.memo(WorkersTab);
