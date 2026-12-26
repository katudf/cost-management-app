import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { CalendarCheck, ListChecks, Gift, Import, Loader2, ChevronRight, ChevronDown, ChevronUp, FileText, X, Plus, Calculator, AlertTriangle, Inbox, Trash2, BookOpen } from 'lucide-react';
import Modal from '../Modal';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import {
    EMPLOYMENT_TYPE_LABEL, PAID_LEAVE_GRANT_STATUS, PAID_LEAVE_GRANT_SOURCE, PAID_LEAVE_BALANCE_STATE,
    PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_STATUS_LABEL, PAID_LEAVE_DECISION,
} from '../../utils/constants';
import { isResigned, todayInJapan } from '../../utils/resignation';
import {
    buildGrantProposals, summarizeBalances, formatDays, defaultExpiresOn, obligationDeadline, groupObligations, isValidLeaveDays,
    describeApprovalProgress, addDays, isShortForApproval,
} from '../../utils/paidLeaveUtils';
import {
    fetchPaidLeaveGrants, fetchPaidLeaveAdjustments, fetchPaidLeaveBalances, fetchPaidLeaveObligations,
    savePaidLeaveGrant, addPaidLeaveAdjustment, countAssignmentPaidLeaveDays, deletePaidLeaveGrant, deletePaidLeaveAdjustment,
    fetchPaidLeaveRequests, fetchPaidLeaveApprovalQueue, fetchPaidLeaveAdminQueue, decidePaidLeave, cancelPaidLeave, decidePaidLeaveGroup,
} from '../../hooks/usePaidLeave';
import { LEAVE_PART_LABEL } from '../../utils/leaveUtils';
import {
    requestOriginText, groupEntries, summarizeLeaveGroup, formatGroupCounts, formatLeaveRange, groupAvailableDays,
} from '../../utils/leaveScreenUtils';
import { askGroupDecision, groupDecisionMessage } from '../paidLeave/leaveGroupDecision';
import LeaveFormDialog from '../paidLeave/LeaveFormDialog';
import { exportLeaveForms } from '../paidLeave/leaveFormExport';
import { isLeaveFormPrintable, leaveFormUnitOf, leaveFormUnits } from '../../utils/paidLeaveFormUtils';
import { openPdfPreviewWindow, showPdfPreviewError } from '../../utils/pdfPreviewWindow';
import { fetchDepartments } from '../../hooks/useOrganization';
import PaidLeaveLedger from '../paidLeave/PaidLeaveLedger';
import { errorReason } from '../../utils/errorMessage';

const SUB_TABS = [
    { key: 'list', label: '一覧', Icon: ListChecks },
    { key: 'requests', label: '申請', Icon: Inbox },
    { key: 'proposals', label: '付与の案', Icon: Gift },
    { key: 'migration', label: '移行', Icon: Import },
    { key: 'ledger', label: '管理簿', Icon: BookOpen },
];

const STATE_LABEL = {
    [PAID_LEAVE_BALANCE_STATE.ACTIVE]: '使える',
    [PAID_LEAVE_BALANCE_STATE.FUTURE]: '付与前',
    [PAID_LEAVE_BALANCE_STATE.EXPIRED]: '時効',
    [PAID_LEAVE_BALANCE_STATE.RESIGNED]: '退職で消えた',
};
const SOURCE_LABEL = {
    [PAID_LEAVE_GRANT_SOURCE.AUTO]: '自動の案',
    [PAID_LEAVE_GRANT_SOURCE.MANUAL]: '手で追加',
    [PAID_LEAVE_GRANT_SOURCE.MIGRATION]: '移行',
};
const PROBLEM_LABEL = {
    hire_date: '入社日が未入力',
    employment_type: '雇用区分が未設定',
    weekly_days: '週の所定労働日数が未入力',
};

const inputClass = 'border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-bold text-slate-700 outline-none focus:border-blue-500';

/**
 * 管理者画面「従業員」タブの「有給」（docs/specs/paid-leave.md §4.1: 一覧・申請・付与の案・移行・管理簿・社員の詳細）
 * @param {object} props
 * @param {Array<object>} props.workers 自社の社員（下請けを除いた Workers）
 * @param {boolean} [props.openRequests] 「申請」を、状態で絞り込まずに開く（トップ画面の「お知らせ」から。§15 T5）
 * @param {boolean} [props.canDecideAll] 管理者・システム管理者。承認者のいる申請も「申請」で決められる（§16）
 * @param {() => void} [props.onOpenedRequests] openRequests を受け取った（次に開くときは、いつもどおり「一覧」から）
 */
export default function PaidLeaveTab({ workers, openRequests = false, onOpenedRequests, canDecideAll = false }) {
    const { showToast } = useToast();
    const [subTab, setSubTab] = useState(openRequests ? 'requests' : 'list');
    // 「申請」を初めに「すべての状態」で開くか（お知らせから開いた最初の 1 回だけ）
    const [requestsShowAll, setRequestsShowAll] = useState(openRequests);
    useEffect(() => {
        if (openRequests) onOpenedRequests?.();
        // 受け取るのは作られたときの 1 回だけ
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        if (subTab !== 'requests') setRequestsShowAll(false);
    }, [subTab]);
    const [grants, setGrants] = useState([]);
    const [adjustments, setAdjustments] = useState([]);
    const [balances, setBalances] = useState([]);
    const [obligations, setObligations] = useState([]);
    const [departments, setDepartments] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    // 2 回目からの読み直しでは下の画面を出したままにする（入れ直すと、絞り込みや選択が消えてちらつくため）
    const [hasLoaded, setHasLoaded] = useState(false);
    const [detailWorkerId, setDetailWorkerId] = useState(null);
    const today = todayInJapan();

    const load = useCallback(async () => {
        setIsLoading(true);
        try {
            const [g, a, b, o, d] = await Promise.all([
                fetchPaidLeaveGrants(), fetchPaidLeaveAdjustments(), fetchPaidLeaveBalances(),
                fetchPaidLeaveObligations(), fetchDepartments(),
            ]);
            setGrants(g);
            setAdjustments(a);
            setBalances(b);
            setObligations(o);
            setDepartments(d);
        } catch (error) {
            console.error('有給の読み込みエラー:', error);
            showToast('有給の読み込みに失敗しました', 'error');
        } finally {
            setIsLoading(false);
            setHasLoaded(true);
        }
    }, [showToast]);

    useEffect(() => { load(); }, [load]);

    const employees = useMemo(
        () => (workers || []).filter(w => !w.subcontractor_id && w.name && w.name.trim() !== ''),
        [workers],
    );
    const summaries = useMemo(() => summarizeBalances(balances), [balances]);
    const proposalRows = useMemo(() => employees.map(w => ({ worker: w, ...buildGrantProposals(w, grants, today) })), [employees, grants, today]);
    const proposalCount = proposalRows.reduce((n, r) => n + r.proposals.length, 0);
    const detailWorker = employees.find(w => w.id === detailWorkerId) || null;

    return (
        <div className="p-6 bg-slate-50 min-h-[600px] space-y-4">
            <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
                    <CalendarCheck className="text-blue-600" /> 有給管理
                </h2>
                <div className="flex flex-wrap gap-1 bg-white p-1 rounded-xl border border-slate-200 shadow-sm">
                    {SUB_TABS.map(({ key, label, Icon }) => (
                        <button
                            key={key}
                            onClick={() => setSubTab(key)}
                            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition ${subTab === key ? 'bg-blue-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}
                        >
                            <Icon size={16} /> {label}
                            {key === 'proposals' && proposalCount > 0 && (
                                <span className={`ml-1 text-[11px] px-1.5 rounded-full ${subTab === key ? 'bg-white text-blue-700' : 'bg-amber-500 text-white'}`}>{proposalCount}</span>
                            )}
                        </button>
                    ))}
                </div>
            </div>

            {isLoading && !hasLoaded ? (
                <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" /> 読み込み中...
                </div>
            ) : (
                <>
                    {subTab === 'list' && (
                        <BalanceList
                            employees={employees}
                            summaries={summaries}
                            obligations={obligations}
                            departments={departments}
                            today={today}
                            onOpen={setDetailWorkerId}
                        />
                    )}
                    {subTab === 'requests' && (
                        <RequestsPanel employees={employees} today={today} onChanged={load} showAll={requestsShowAll} canDecideAll={canDecideAll} />
                    )}
                    {subTab === 'proposals' && (
                        <GrantProposals rows={proposalRows} onSaved={load} />
                    )}
                    {subTab === 'migration' && (
                        <MigrationForm employees={employees} grants={grants} today={today} onSaved={load} />
                    )}
                    {subTab === 'ledger' && (
                        <PaidLeaveLedger employees={employees} grants={grants} adjustments={adjustments} balances={balances} today={today} />
                    )}
                </>
            )}

            {detailWorker && (
                <WorkerDetail
                    worker={detailWorker}
                    grants={grants.filter(g => g.worker_id === detailWorker.id)}
                    adjustments={adjustments}
                    balances={balances.filter(b => b.worker_id === detailWorker.id)}
                    onClose={() => setDetailWorkerId(null)}
                    onSaved={load}
                />
            )}
        </div>
    );
}

/** 一覧: 社員ごとの残り・次に失効する分・年 5 日 */
const BalanceList = ({ employees, summaries, obligations, departments, today, onOpen }) => {
    const [typeFilter, setTypeFilter] = useState('');
    const [deptFilter, setDeptFilter] = useState('');
    const [showResigned, setShowResigned] = useState(false);
    const deptName = useMemo(() => new Map(departments.map(d => [d.id, d.name])), [departments]);
    // 付与の期間が重なる人は、期間ごとに出す（期限の早い順）
    const obligationsByWorker = useMemo(() => groupObligations(obligations), [obligations]);

    const rows = employees.filter(w => (showResigned || !isResigned(w.resignation_date))
        && (!typeFilter || (typeFilter === 'none' ? !w.employment_type : w.employment_type === typeFilter))
        && (!deptFilter || (deptFilter === 'none' ? !w.department_id : String(w.department_id) === deptFilter)));

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center gap-3 p-4 border-b border-slate-100">
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="雇用区分で絞り込む" className={inputClass}>
                    <option value="">雇用区分：すべて</option>
                    {Object.entries(EMPLOYMENT_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    <option value="none">未設定</option>
                </select>
                <select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="部署で絞り込む" className={inputClass}>
                    <option value="">部署：すべて</option>
                    {departments.filter(d => d.is_active).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                    <option value="none">所属なし</option>
                </select>
                <label className="inline-flex items-center gap-2 text-sm font-bold text-slate-600 cursor-pointer">
                    <input type="checkbox" checked={showResigned} onChange={(e) => setShowResigned(e.target.checked)} className="w-4 h-4" />
                    退職者も出す
                </label>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-500 text-xs">
                        <tr>
                            <th className="text-left px-4 py-2">社員</th>
                            <th className="text-left px-4 py-2">雇用区分・部署</th>
                            <th className="text-right px-4 py-2">残り</th>
                            <th className="text-left px-4 py-2">次に失効</th>
                            <th className="text-left px-4 py-2">年 5 日（取得／期限）</th>
                            <th className="px-2 py-2" />
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {rows.map(w => {
                            const s = summaries.get(w.id);
                            const workerObligations = obligationsByWorker.get(w.id) || [];
                            return (
                                <tr key={w.id} className="hover:bg-blue-50/50 cursor-pointer" onClick={() => onOpen(w.id)}>
                                    <td className="px-4 py-2.5 font-bold text-slate-800">
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); onOpen(w.id); }}
                                            className="font-bold text-slate-800 hover:text-blue-700 hover:underline text-left"
                                        >
                                            {w.name}
                                        </button>
                                        {isResigned(w.resignation_date) && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-600">退職</span>}
                                        {w.paid_leave_eligible === false && <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500">有給の対象外</span>}
                                    </td>
                                    <td className="px-4 py-2.5 text-slate-500 text-xs">
                                        {EMPLOYMENT_TYPE_LABEL[w.employment_type] || <span className="text-amber-600 font-bold">雇用区分 未設定</span>}
                                        {' ・ '}{deptName.get(w.department_id) || '所属なし'}
                                    </td>
                                    <td className="px-4 py-2.5 text-right font-bold text-slate-800">
                                        {s ? `${formatDays(s.remaining)} 日` : <span className="text-slate-300">記録なし</span>}
                                    </td>
                                    <td className="px-4 py-2.5 text-xs text-slate-600">
                                        {s?.nextExpiry ? `${s.nextExpiry.date} に ${formatDays(s.nextExpiry.days)} 日` : '-'}
                                    </td>
                                    <td className="px-4 py-2.5 text-xs">
                                        {workerObligations.length > 0 ? workerObligations.map(o => {
                                            const shortfall = Number(o.shortfall_days);
                                            return (
                                                <span key={o.grant_id} className={`block ${shortfall > 0 ? 'text-amber-700 font-bold' : 'text-green-700 font-bold'}`}>
                                                    {formatDays(o.taken_days)} 日／{o.deadline}
                                                    {shortfall > 0 ? `（あと ${formatDays(shortfall)} 日）` : '（達成）'}
                                                </span>
                                            );
                                        }) : <span className="text-slate-300">対象外</span>}
                                    </td>
                                    <td className="px-2 py-2.5 text-slate-300"><ChevronRight size={16} /></td>
                                </tr>
                            );
                        })}
                        {rows.length === 0 && (
                            <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400 font-bold">該当する社員がいません</td></tr>
                        )}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-slate-400 px-4 py-2">年 5 日は今日（{today}）を含む付与の期間の取得日数です（10 日以上の付与が対象）。</p>
        </div>
    );
};

/** 付与の案: 確定・日数を直して確定・外す */
const GrantProposals = ({ rows, onSaved }) => {
    const { showToast } = useToast();
    const { prompt } = useConfirm();
    const [editedDays, setEditedDays] = useState({});
    const [busyKey, setBusyKey] = useState(null);

    const withProposals = rows.filter(r => r.proposals.length > 0);
    const withProblems = rows.filter(r => r.problem);

    const handleConfirm = async (worker, proposal, exclude = false) => {
        const key = `${worker.id}:${proposal.grantDate}`;
        const raw = editedDays[key];
        // 外すときは日数の欄を使わないので、確かめない
        const days = exclude || raw === undefined || raw === '' ? proposal.days : Number(raw);
        if (!isValidLeaveDays(days)) {
            showToast('日数は 0.5 日単位で入れてください', 'error');
            return;
        }
        let note = null;
        if (exclude || days !== proposal.days) {
            note = await prompt({
                title: exclude ? '付与の案を外す' : '日数を直して確定',
                message: exclude
                    ? `${worker.name} の ${proposal.grantDate} の付与を外します。理由を入れてください（例: 出勤率 8 割未満）。`
                    : `${worker.name} の ${proposal.grantDate} の付与を ${formatDays(days)} 日（案は ${proposal.days} 日）で確定します。理由を入れてください。`,
                placeholder: '理由',
                confirmText: exclude ? '外す' : '確定する',
            });
            if (note === null) return;
            if (!note.trim()) {
                showToast('理由を入れてください', 'error');
                return;
            }
        }
        setBusyKey(key);
        try {
            await savePaidLeaveGrant({
                workerId: worker.id,
                grantDate: proposal.grantDate,
                days: exclude ? proposal.days : days,
                source: PAID_LEAVE_GRANT_SOURCE.AUTO,
                status: exclude ? PAID_LEAVE_GRANT_STATUS.EXCLUDED : PAID_LEAVE_GRANT_STATUS.CONFIRMED,
                basis: { ...proposal.basis, proposed_days: proposal.days },
                note,
            });
            showToast(exclude ? '付与の案を外しました' : `${worker.name} に ${formatDays(days)} 日を付与しました`, 'success');
            await onSaved();
        } catch (error) {
            console.error('付与の保存エラー:', error);
            showToast(`付与を保存できませんでした: ${errorReason(error)}`, 'error');
        } finally {
            setBusyKey(null);
        }
    };

    return (
        <div className="space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <p className="text-xs text-slate-500 px-4 pt-4">
                    入社日から数えた付与日が来た（または 30 日以内に来る）社員の案です。確定すると残日数に入ります。出勤率 8 割に届かなかった人などは「外す」を使ってください。
                </p>
                {withProposals.length === 0 ? (
                    <p className="px-4 py-8 text-center text-slate-400 font-bold">いま確定する付与の案はありません</p>
                ) : (
                    <ul className="divide-y divide-slate-100 mt-2">
                        {withProposals.flatMap(({ worker, proposals }) => proposals.map(p => {
                            const key = `${worker.id}:${p.grantDate}`;
                            return (
                                <li key={key} className="flex flex-wrap items-center gap-3 px-4 py-3">
                                    <span className="font-bold text-slate-800 min-w-[8rem]">{worker.name}</span>
                                    {worker.on_leave_of_absence && (
                                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">休職中</span>
                                    )}
                                    <span className="text-sm text-slate-600">付与日 {p.grantDate}</span>
                                    <span className="text-xs text-slate-400">勤続 {p.tenureMonths / 12} 年・{EMPLOYMENT_TYPE_LABEL[worker.employment_type]}</span>
                                    <label className="flex items-center gap-1 text-sm font-bold text-slate-600 ml-auto">
                                        <input
                                            type="number"
                                            min="0"
                                            step="0.5"
                                            value={editedDays[key] ?? p.days}
                                            onChange={(e) => setEditedDays(prev => ({ ...prev, [key]: e.target.value }))}
                                            aria-label={`${worker.name}の付与日数`}
                                            className={`${inputClass} w-20 text-right`}
                                        />
                                        日
                                    </label>
                                    <button
                                        onClick={() => handleConfirm(worker, p)}
                                        disabled={busyKey !== null}
                                        className="px-3 py-1.5 rounded-lg text-sm font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                                    >
                                        確定
                                    </button>
                                    <button
                                        onClick={() => handleConfirm(worker, p, true)}
                                        disabled={busyKey !== null}
                                        className="px-3 py-1.5 rounded-lg text-sm font-bold text-slate-500 border border-slate-200 hover:bg-slate-100 disabled:opacity-50"
                                    >
                                        外す
                                    </button>
                                </li>
                            );
                        }))}
                    </ul>
                )}
            </div>
            {withProblems.length > 0 && (
                <div className="bg-amber-50 rounded-xl border border-amber-200 p-4">
                    <h4 className="font-bold text-amber-800 mb-2 flex items-center gap-2"><AlertTriangle size={16} /> 案を出せない社員</h4>
                    <ul className="text-sm text-amber-800 space-y-1">
                        {withProblems.map(({ worker, problem }) => (
                            <li key={worker.id}>{worker.name}：{PROBLEM_LABEL[problem]}（従業員の画面で入れてください）</li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
};

const emptyMigrationRow = () => ({ grantDate: '', expiresOn: '', days: '', taken: '' });

/** 移行: 使い始めるときの残日数を、有効期限ごとに入れる（L6） */
const MigrationForm = ({ employees, grants, today, onSaved }) => {
    const { showToast } = useToast();
    const [workerId, setWorkerId] = useState('');
    const [rows, setRows] = useState([emptyMigrationRow()]);
    const [isSaving, setIsSaving] = useState(false);
    const [countingIndex, setCountingIndex] = useState(null);

    const recordedWorkerIds = useMemo(() => new Set(grants.map(g => g.worker_id)), [grants]);
    const candidates = employees.filter(w => !isResigned(w.resignation_date) && w.paid_leave_eligible !== false);
    const pending = candidates.filter(w => !recordedWorkerIds.has(w.id));

    const updateRow = (index, patch) => setRows(prev => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));

    const handleCount = async (index) => {
        const row = rows[index];
        if (!workerId || !row.grantDate) {
            showToast('社員と付与日を先に入れてください', 'error');
            return;
        }
        const end = obligationDeadline(row.grantDate);
        setCountingIndex(index);
        try {
            const days = await countAssignmentPaidLeaveDays(Number(workerId), row.grantDate, end < today ? end : today);
            updateRow(index, { taken: String(days) });
        } catch (error) {
            console.error('配置表の有給の集計エラー:', error);
            showToast('配置表から数えられませんでした', 'error');
        } finally {
            setCountingIndex(null);
        }
    };

    const handleSave = async () => {
        const filled = rows.filter(r => r.grantDate || r.days !== '');
        if (!workerId || filled.length === 0) {
            showToast('社員と、付与日・残日数を入れてください', 'error');
            return;
        }
        for (const r of filled) {
            if (!r.grantDate || r.days === '' || !isValidLeaveDays(Number(r.days))) {
                showToast('付与日と残日数（0.5 日単位）をすべての行に入れてください', 'error');
                return;
            }
        }
        setIsSaving(true);
        try {
            for (const r of filled) {
                await savePaidLeaveGrant({
                    workerId: Number(workerId),
                    grantDate: r.grantDate,
                    expiresOn: r.expiresOn || defaultExpiresOn(r.grantDate),
                    days: Number(r.days),
                    source: PAID_LEAVE_GRANT_SOURCE.MIGRATION,
                    preSystemTakenDays: Number(r.taken) || 0,
                    note: '使い始めの残日数',
                });
                // 記録できた行はフォームから外す（途中で失敗したとき、直して押し直せば残りだけが記録される）
                setRows(prev => {
                    const next = prev.filter(x => x !== r);
                    return next.length > 0 ? next : [emptyMigrationRow()];
                });
            }
            showToast('使い始めの残日数を記録しました', 'success');
            setWorkerId('');
            await onSaved();
        } catch (error) {
            console.error('移行の保存エラー:', error);
            showToast(`保存できませんでした（記録できた行はフォームから外しました）: ${errorReason(error)}`, 'error');
            await onSaved();
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
            <p className="text-xs text-slate-500">
                使い始めるときに、社員ごとの今の残日数を有効期限ごとに 1 回だけ入れます。
                「取った日数」はその付与日から 1 年の間に取った日数で、年 5 日の判定に使います（配置表から数えた案を出せます）。
            </p>
            {pending.length > 0 && (
                <p className="text-xs font-bold text-amber-700">まだ記録がない社員: {pending.map(w => w.name).join('、')}</p>
            )}
            <select value={workerId} onChange={(e) => setWorkerId(e.target.value)} aria-label="移行する社員" className={`${inputClass} min-w-[220px]`}>
                <option value="">社員を選ぶ</option>
                {candidates.map(w => (
                    <option key={w.id} value={w.id}>{w.name}{recordedWorkerIds.has(w.id) ? '（記録あり）' : ''}</option>
                ))}
            </select>
            <div className="space-y-2">
                {rows.map((r, index) => (
                    <div key={index} className="flex flex-wrap items-end gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
                        <label className="text-xs font-bold text-slate-500">付与日
                            <input type="date" value={r.grantDate} onChange={(e) => updateRow(index, { grantDate: e.target.value })} className={`${inputClass} block mt-1`} />
                        </label>
                        <label className="text-xs font-bold text-slate-500">有効期限（空なら 2 年後の前日）
                            <input type="date" value={r.expiresOn} onChange={(e) => updateRow(index, { expiresOn: e.target.value })}
                                placeholder={r.grantDate ? defaultExpiresOn(r.grantDate) : ''} className={`${inputClass} block mt-1`} />
                        </label>
                        <label className="text-xs font-bold text-slate-500">今の残日数
                            <input type="number" min="0" step="0.5" value={r.days} onChange={(e) => updateRow(index, { days: e.target.value })} className={`${inputClass} block mt-1 w-24 text-right`} />
                        </label>
                        <label className="text-xs font-bold text-slate-500">その期間に取った日数
                            <input type="number" min="0" step="0.5" value={r.taken} onChange={(e) => updateRow(index, { taken: e.target.value })} className={`${inputClass} block mt-1 w-24 text-right`} />
                        </label>
                        <button
                            type="button"
                            onClick={() => handleCount(index)}
                            disabled={countingIndex !== null}
                            className="px-3 py-1.5 rounded-lg text-xs font-bold text-blue-700 border border-blue-200 hover:bg-blue-50 flex items-center gap-1 disabled:opacity-50"
                        >
                            <Calculator size={14} /> 配置表から数える
                        </button>
                        {rows.length > 1 && (
                            <button
                                type="button"
                                onClick={() => setRows(prev => prev.filter((_, i) => i !== index))}
                                aria-label="この行を消す"
                                title="この行を消す"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>
                ))}
            </div>
            <div className="flex flex-wrap gap-2 justify-between">
                <button
                    type="button"
                    onClick={() => setRows(prev => [...prev, emptyMigrationRow()])}
                    className="px-3 py-2 rounded-lg text-sm font-bold text-slate-600 border border-slate-200 hover:bg-slate-50 flex items-center gap-1"
                >
                    <Plus size={16} /> 有効期限の違う分を足す
                </button>
                <button
                    type="button"
                    onClick={handleSave}
                    disabled={isSaving || !workerId}
                    className="px-4 py-2 rounded-lg text-sm font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                    記録する
                </button>
            </div>
        </div>
    );
};

/** 社員の詳細: 付与分ごとの残り・修正の履歴・手での修正・手で付与を追加 */
const WorkerDetail = ({ worker, grants, adjustments, balances, onClose, onSaved }) => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const [adjust, setAdjust] = useState({ grantId: '', delta: '', reason: '' });
    const [manual, setManual] = useState({ grantDate: '', days: '', reason: '' });
    const [isSaving, setIsSaving] = useState(false);
    const balanceByGrant = useMemo(() => new Map(balances.map(b => [b.grant_id, b])), [balances]);
    const grantIds = useMemo(() => new Set(grants.map(g => g.id)), [grants]);
    const ownAdjustments = adjustments.filter(a => grantIds.has(a.grant_id));
    const confirmedGrants = grants.filter(g => g.status === PAID_LEAVE_GRANT_STATUS.CONFIRMED);

    const run = async (action, successMessage, reset) => {
        setIsSaving(true);
        try {
            await action();
            showToast(successMessage, 'success');
            reset();
            await onSaved();
        } catch (error) {
            console.error('有給の保存エラー:', error);
            showToast(`保存できませんでした: ${errorReason(error)}`, 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleAdjust = () => {
        const delta = Number(adjust.delta);
        if (!adjust.grantId || !delta || !adjust.reason.trim()) {
            showToast('付与分・増減・理由を入れてください', 'error');
            return;
        }
        run(() => addPaidLeaveAdjustment(Number(adjust.grantId), delta, adjust.reason.trim()), '修正を記録しました',
            () => setAdjust({ grantId: '', delta: '', reason: '' }));
    };

    const handleDeleteGrant = async (g) => {
        const adjCount = ownAdjustments.filter(a => a.grant_id === g.id).length;
        const used = Number(balanceByGrant.get(g.id)?.used_days || 0);
        const ok = await confirm({
            title: '手で追加した付与を消す',
            message: `${g.grant_date} 付与分（${formatDays(g.days)} 日・${g.note || '理由なし'}）を消します。`
                + (adjCount ? `この付与分の手での修正 ${adjCount} 件も一緒に消えます。` : '')
                + (used ? `この付与分から引いていた ${formatDays(used)} 日の有給は、ほかの付与分から引き直します。` : '')
                + '元に戻せません。',
            confirmText: '消す',
        });
        if (ok) run(() => deletePaidLeaveGrant(g.id), '付与を消しました', () => {});
    };

    const handleDeleteAdjustment = async (a, g) => {
        const ok = await confirm({
            title: '手での修正を消す',
            message: `${g?.grant_date ?? ''} 付与分の ${Number(a.delta_days) > 0 ? '+' : ''}${formatDays(a.delta_days)} 日（${a.reason}）を消します。元に戻せません。`,
            confirmText: '消す',
        });
        if (ok) run(() => deletePaidLeaveAdjustment(a.id), '修正を消しました', () => {});
    };

    const handleManual = () => {
        const days = Number(manual.days);
        if (!manual.grantDate || manual.days === '' || !Number.isFinite(days) || days < 0 || !manual.reason.trim()) {
            showToast('付与日・日数・理由を入れてください', 'error');
            return;
        }
        run(() => savePaidLeaveGrant({ workerId: worker.id, grantDate: manual.grantDate, days, source: PAID_LEAVE_GRANT_SOURCE.MANUAL, note: manual.reason.trim() }),
            '付与を追加しました', () => setManual({ grantDate: '', days: '', reason: '' }));
    };

    return (
        <Modal
            label={`${worker.name} の有給`}
            onClose={onClose}
            overlayClassName="fixed inset-0 z-50 bg-slate-900/40 flex justify-end"
            className="w-full max-w-2xl h-full bg-white shadow-2xl overflow-y-auto p-6 space-y-5"
        >
            <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-slate-800">{worker.name} の有給</h3>
                <button onClick={onClose} aria-label="閉じる" title="閉じる" className="p-2 rounded-lg text-slate-400 hover:bg-slate-100">
                    <X size={20} />
                </button>
            </div>
            <p className="text-xs text-slate-500">
                入社日 {worker.hireDate || '未入力'}・{EMPLOYMENT_TYPE_LABEL[worker.employment_type] || '雇用区分 未設定'}
                {worker.on_leave_of_absence ? '・休職中' : ''}
            </p>

            <section>
                <h4 className="font-bold text-slate-700 mb-2">付与の記録</h4>
                {grants.length === 0 ? (
                    <p className="text-sm text-slate-400">記録がありません</p>
                ) : (
                    <table className="w-full text-sm">
                        <thead className="text-xs text-slate-500 bg-slate-50">
                            <tr>
                                <th className="text-left px-2 py-1.5">付与日</th>
                                <th className="text-left px-2 py-1.5">期限</th>
                                <th className="text-right px-2 py-1.5">付与</th>
                                <th className="text-right px-2 py-1.5">修正</th>
                                <th className="text-right px-2 py-1.5">残り</th>
                                <th className="text-left px-2 py-1.5">状態</th>
                                <th className="px-2 py-1.5"><span className="sr-only">操作</span></th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {grants.map(g => {
                                const b = balanceByGrant.get(g.id);
                                return (
                                    <tr key={g.id} className={g.status === PAID_LEAVE_GRANT_STATUS.EXCLUDED ? 'text-slate-400' : ''}>
                                        <td className="px-2 py-1.5">{g.grant_date}<span className="ml-1 text-[10px] text-slate-400">{SOURCE_LABEL[g.source]}</span></td>
                                        <td className="px-2 py-1.5">{g.expires_on}</td>
                                        <td className="px-2 py-1.5 text-right">{formatDays(g.days)}</td>
                                        <td className="px-2 py-1.5 text-right">{b && Number(b.adjusted_days) !== 0 ? formatDays(b.adjusted_days) : ''}</td>
                                        <td className="px-2 py-1.5 text-right font-bold">{b ? formatDays(b.remaining_days) : '-'}</td>
                                        <td className="px-2 py-1.5 text-xs">
                                            {g.status === PAID_LEAVE_GRANT_STATUS.EXCLUDED ? `外した（${g.note}）` : STATE_LABEL[b?.state] || ''}
                                        </td>
                                        <td className="px-2 py-1.5 text-right">
                                            {g.source === PAID_LEAVE_GRANT_SOURCE.MANUAL && (
                                                <button type="button" onClick={() => handleDeleteGrant(g)} disabled={isSaving}
                                                    aria-label={`${g.grant_date} の手で追加した付与を消す`} title="手で追加した付与を消す"
                                                    className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-50">
                                                    <Trash2 size={14} />
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </section>

            {ownAdjustments.length > 0 && (
                <section>
                    <h4 className="font-bold text-slate-700 mb-2">修正の履歴</h4>
                    <ul className="text-sm text-slate-600 space-y-1">
                        {ownAdjustments.map(a => {
                            const g = grants.find(x => x.id === a.grant_id);
                            return (
                                <li key={a.id} className="flex items-center gap-2">
                                    <span>{String(a.created_at).slice(0, 10)}：{g?.grant_date} 付与分を {Number(a.delta_days) > 0 ? '+' : ''}{formatDays(a.delta_days)} 日（{a.reason}）</span>
                                    <button type="button" onClick={() => handleDeleteAdjustment(a, g)} disabled={isSaving}
                                        aria-label={`${g?.grant_date ?? ''} 付与分の修正を消す`} title="この修正を消す"
                                        className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-50">
                                        <Trash2 size={14} />
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}

            <section className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
                <h4 className="font-bold text-slate-700">手での修正</h4>
                <div className="flex flex-wrap gap-2 items-center">
                    <select value={adjust.grantId} onChange={(e) => setAdjust({ ...adjust, grantId: e.target.value })} aria-label="修正する付与分" className={inputClass}>
                        <option value="">付与分を選ぶ</option>
                        {confirmedGrants.map(g => <option key={g.id} value={g.id}>{g.grant_date} 付与分</option>)}
                    </select>
                    <input type="number" step="0.5" value={adjust.delta} onChange={(e) => setAdjust({ ...adjust, delta: e.target.value })}
                        placeholder="増減（例 -1）" aria-label="増減する日数" className={`${inputClass} w-28`} />
                    <input type="text" value={adjust.reason} onChange={(e) => setAdjust({ ...adjust, reason: e.target.value })}
                        placeholder="理由（必須）" aria-label="修正の理由" className={`${inputClass} flex-1 min-w-[10rem]`} />
                    <button onClick={handleAdjust} disabled={isSaving} className="px-3 py-1.5 rounded-lg text-sm font-bold bg-blue-600 text-white disabled:opacity-50">記録する</button>
                </div>
            </section>

            <section className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-2">
                <h4 className="font-bold text-slate-700">付与を手で追加</h4>
                <div className="flex flex-wrap gap-2 items-center">
                    <input type="date" value={manual.grantDate} onChange={(e) => setManual({ ...manual, grantDate: e.target.value })} aria-label="付与日" className={inputClass} />
                    <input type="number" min="0" step="0.5" value={manual.days} onChange={(e) => setManual({ ...manual, days: e.target.value })}
                        placeholder="日数" aria-label="付与日数" className={`${inputClass} w-24`} />
                    <input type="text" value={manual.reason} onChange={(e) => setManual({ ...manual, reason: e.target.value })}
                        placeholder="理由（必須）" aria-label="追加の理由" className={`${inputClass} flex-1 min-w-[10rem]`} />
                    <button onClick={handleManual} disabled={isSaving} className="px-3 py-1.5 rounded-lg text-sm font-bold bg-blue-600 text-white disabled:opacity-50">追加する</button>
                </div>
                {manual.grantDate && (
                    <p className="text-xs text-slate-400">有効期限は {defaultExpiresOn(manual.grantDate)}（付与日の 2 年後の前日）になります。</p>
                )}
            </section>
        </Modal>
    );
};

const REQUEST_STATUS_STYLE = {
    [PAID_LEAVE_REQUEST_STATUS.PENDING]: 'bg-amber-100 text-amber-800',
    [PAID_LEAVE_REQUEST_STATUS.APPROVED]: 'bg-green-100 text-green-800',
    [PAID_LEAVE_REQUEST_STATUS.REJECTED]: 'bg-red-100 text-red-700',
    [PAID_LEAVE_REQUEST_STATUS.WITHDRAWN]: 'bg-slate-100 text-slate-500',
    [PAID_LEAVE_REQUEST_STATUS.CANCELLED]: 'bg-slate-100 text-slate-500',
};

/**
 * 申請: 決められる承認待ち・申請の一覧（承認済みの取り消し）。
 * 決められる承認待ちは、事務は承認者なしの申請だけ、管理者（canDecideAll）は自分の申請を除くすべて（§16）
 */
const RequestsPanel = ({ employees, today, onChanged, showAll = false, canDecideAll = false }) => {
    const { showToast } = useToast();
    const { confirm, prompt } = useConfirm();
    const [requests, setRequests] = useState([]);
    const [queue, setQueue] = useState([]);
    // 初めは承認待ち。お知らせから開いたときは、決まった申請も見えるよう「すべての状態」
    const [statusFilter, setStatusFilter] = useState(showAll ? '' : PAID_LEAVE_REQUEST_STATUS.PENDING);
    const [isLoading, setIsLoading] = useState(true);
    const [hasLoaded, setHasLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    // 開いているまとまり（期間でまとめて入れた有給。§12 C9）
    const [openGroups, setOpenGroups] = useState(() => new Set());
    // 申請書（§13）: 1 枚出す前の画面と、まとめて出している最中
    const [formUnit, setFormUnit] = useState(null);
    const [isExporting, setIsExporting] = useState(false);
    const names = useMemo(() => new Map(employees.map(w => [w.id, w.name])), [employees]);
    const toggleGroup = (key) => setOpenGroups(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
    });

    const load = useCallback(async () => {
        setIsLoading(true);
        try {
            const [r, q] = await Promise.all([
                fetchPaidLeaveRequests({ from: addDays(today, -400) }),
                canDecideAll
                    ? fetchPaidLeaveAdminQueue()
                    : fetchPaidLeaveApprovalQueue().then(items => items.filter(item => item.proxy)),
            ]);
            setRequests(r);
            setQueue(q);
        } catch (error) {
            console.error('有給の申請の読み込みエラー:', error);
            showToast('有給の申請を読み込めませんでした', 'error');
        } finally {
            setIsLoading(false);
            setHasLoaded(true);
        }
    }, [today, showToast, canDecideAll]);

    useEffect(() => { load(); }, [load]);

    const act = async (action, message) => {
        setBusy(true);
        try {
            const result = await action();
            showToast(typeof message === 'function' ? message(result) : message, 'success');
            // 申請の一覧と、タブの残日数・年 5 日を読み直す（どちらも画面は出したまま）
            await Promise.all([load(), onChanged()]);
        } catch (error) {
            console.error('有給の申請の操作エラー:', error);
            showToast(errorReason(error, '操作に失敗しました'), 'error');
        } finally {
            setBusy(false);
        }
    };

    const handleDecide = async (item, decision) => {
        let comment = null;
        if (decision === PAID_LEAVE_DECISION.REJECTED) {
            comment = await prompt({
                title: '有給の却下',
                message: `${item.worker_name} さんの ${item.leave_date}（${LEAVE_PART_LABEL[item.part]}）を却下します。理由を入れてください。`,
                placeholder: '却下の理由',
                confirmText: '却下する',
            });
            if (comment === null) return;
            if (!comment.trim()) {
                showToast('却下の理由を入れてください', 'error');
                return;
            }
        } else if (isShortForApproval(item)) {
            const ok = await confirm({
                title: '残日数が足りません',
                message: `${item.worker_name} さんは使える残りが ${formatDays(item.available_days)} 日です。それでも承認しますか？`,
                confirmText: '承認する',
            });
            if (!ok) return;
        }
        act(() => decidePaidLeave(item.request_id, decision, comment, { asAdmin: canDecideAll }), (result) => (
            result === PAID_LEAVE_REQUEST_STATUS.PENDING ? '承認しました（次の段の承認待ちになりました）'
                : result === PAID_LEAVE_REQUEST_STATUS.APPROVED ? '承認しました' : '却下しました'));
    };

    const handleDecideGroup = async (items, decision) => {
        const { ok, comment } = await askGroupDecision(items, decision, { confirm, prompt, showToast });
        if (!ok) return;
        act(() => decidePaidLeaveGroup(items[0].group_id, decision, comment, { asAdmin: canDecideAll }), groupDecisionMessage);
    };

    const handleCancel = async (r) => {
        const reason = await prompt({
            title: '有給の取り消し',
            message: `${names.get(r.worker_id) || ''} さんの ${r.leave_date}（${LEAVE_PART_LABEL[r.part]}）の有給を取り消します。配置表からも消え、残日数に戻ります。理由を入れてください。`,
            placeholder: '取り消しの理由',
            confirmText: '取り消す',
        });
        if (reason === null) return;
        if (!reason.trim()) {
            showToast('取り消しの理由を入れてください', 'error');
            return;
        }
        act(() => cancelPaidLeave(r.id, reason.trim()), '有給を取り消しました');
    };

    const shown = requests.filter(r => !statusFilter || r.status === statusFilter);
    const queueEntries = groupEntries(queue, q => q.group_id || null, q => `request-${q.request_id}`);
    const shownEntries = groupEntries(shown, r => r.group_id || null, r => `request-${r.id}`);
    // 表示中の申請の申請書（まとまりは、表示中に 1 日でもあれば全部の日で 1 枚。R4）
    const shownUnits = leaveFormUnits(requests.filter(r => shown.some(s => s.id === r.id || (s.group_id && s.group_id === r.group_id))));

    const handleExportAll = async () => {
        if (isExporting || shownUnits.length === 0) return;
        setIsExporting(true);
        const previewWindow = openPdfPreviewWindow('申請書を生成中...');
        try {
            await exportLeaveForms(shownUnits, {}, previewWindow);
        } catch (error) {
            console.error('申請書の出力エラー:', error);
            showPdfPreviewError(previewWindow, errorReason(error));
            showToast(errorReason(error, '申請書を出せませんでした'), 'error');
        } finally {
            setIsExporting(false);
        }
    };

    const printButton = (request) => (
        <button type="button" onClick={() => setFormUnit(leaveFormUnitOf(request, requests))} title="申請書を出す"
            className="px-2 py-1 rounded-md text-xs font-bold border border-blue-200 text-blue-700 flex items-center gap-1">
            <FileText size={14} aria-hidden="true" /> 申請書
        </button>
    );

    // 今の段と承認者（管理者の一覧だけ。事務の一覧は承認者なしの申請しか無い）
    const approverText = (item) => canDecideAll && (
        <span className="text-xs text-amber-800">
            {item.step_count > 1 && `${item.step}/${item.step_count} 段目・`}{item.approver_name ? `承認者 ${item.approver_name}` : '承認者なし'}
        </span>
    );

    const renderQueueItem = (item) => (
        <li key={item.request_id} className="bg-white border border-amber-200 rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-bold text-slate-800">{item.worker_name}</span>
            <span className="font-bold text-slate-700">{item.leave_date}（{LEAVE_PART_LABEL[item.part]}）</span>
            <span className="text-xs text-slate-500">{requestOriginText(item)}</span>
            {approverText(item)}
            <span className={`text-xs font-bold ${isShortForApproval(item) ? 'text-red-600' : 'text-slate-500'}`}>
                使える残り {formatDays(item.available_days)} 日
            </span>
            <div className="ml-auto flex gap-2">
                <button type="button" disabled={busy} onClick={() => handleDecide(item, PAID_LEAVE_DECISION.APPROVED)}
                    className="px-3 py-1.5 rounded-lg text-sm font-bold bg-green-600 text-white disabled:opacity-50">承認</button>
                <button type="button" disabled={busy} onClick={() => handleDecide(item, PAID_LEAVE_DECISION.REJECTED)}
                    className="px-3 py-1.5 rounded-lg text-sm font-bold border border-red-300 text-red-600 disabled:opacity-50">却下</button>
            </div>
        </li>
    );

    const renderRequest = (r, inGroup = false) => (
        <li key={r.id} className="px-4 py-2.5 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-bold text-slate-800 min-w-[7rem]">{names.get(r.worker_id) || `#${r.worker_id}`}</span>
            <span className="font-bold text-slate-700">{r.leave_date}（{LEAVE_PART_LABEL[r.part]}）</span>
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${REQUEST_STATUS_STYLE[r.status]}`}>{PAID_LEAVE_REQUEST_STATUS_LABEL[r.status]}</span>
            <span className="text-xs text-slate-400">{requestOriginText(r)}</span>
            {r.insufficient_balance && <span className="text-xs font-bold text-red-600">残日数不足で申請</span>}
            {r.status === PAID_LEAVE_REQUEST_STATUS.PENDING && <span className="text-xs text-amber-700">{describeApprovalProgress(r, names)}</span>}
            <div className="ml-auto flex gap-2">
                {!inGroup && isLeaveFormPrintable(r) && printButton(r)}
                {r.status === PAID_LEAVE_REQUEST_STATUS.APPROVED && (
                    <button type="button" disabled={busy} onClick={() => handleCancel(r)}
                        className="px-2 py-1 rounded-md text-xs font-bold border border-red-200 text-red-600 disabled:opacity-50">
                        取り消す
                    </button>
                )}
            </div>
        </li>
    );

    const groupToggle = (key) => (
        <button type="button" onClick={() => toggleGroup(key)} aria-expanded={openGroups.has(key)}
            className="px-2 py-1 rounded-md text-xs font-bold border border-slate-200 text-slate-600 flex items-center gap-1">
            日ごとに見る {openGroups.has(key) ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        </button>
    );

    if (isLoading && !hasLoaded) {
        return <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400"><Loader2 className="w-6 h-6 animate-spin mx-auto" /></div>;
    }

    return (
        <div className="space-y-4">
            {formUnit && <LeaveFormDialog unit={formUnit} onClose={() => setFormUnit(null)} />}
            {queue.length > 0 && (
                <div className="bg-amber-50 rounded-xl border border-amber-200 p-4">
                    <h4 className="font-bold text-amber-900 mb-1">{canDecideAll ? '承認待ち' : '承認者のいない承認待ち'}（{queueEntries.length}件）</h4>
                    <p className="text-xs text-amber-800 mb-3">
                        {canDecideAll
                            ? '管理者は、承認者に代わってすべての申請を決められます（自分の申請を除く）。2 段の承認は、1 回で今の段だけが進みます。'
                            : '所属がない・部署長が空席や退職の社員の申請です。事務・管理者が代わりに決めます。'}
                    </p>
                    <ul className="space-y-2">
                        {queueEntries.map(entry => {
                            if (entry.type === 'item') return renderQueueItem(entry.item);
                            const items = entry.items;
                            const first = items[0];
                            const days = items.reduce((n, i) => n + Number(i.days), 0);
                            const short = items.some(isShortForApproval);
                            return (
                                <li key={entry.key} className="bg-amber-100/40 border border-amber-300 rounded-lg px-3 py-2 text-sm">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-slate-800">{first.worker_name}</span>
                                        <span className="font-bold text-slate-700">{formatLeaveRange(first.leave_date, items[items.length - 1].leave_date)}</span>
                                        <span className="font-bold text-amber-700">有給 {formatDays(days)} 日</span>
                                        <span className="text-xs text-slate-500">{requestOriginText(first)}</span>
                                        {items.every(i => i.step === first.step && i.approver_name === first.approver_name) && approverText(first)}
                                        <span className={`text-xs font-bold ${short ? 'text-red-600' : 'text-slate-500'}`}>
                                            使える残り {formatDays(groupAvailableDays(items))} 日
                                        </span>
                                        <div className="ml-auto flex gap-2">
                                            <button type="button" disabled={busy} onClick={() => handleDecideGroup(items, PAID_LEAVE_DECISION.APPROVED)}
                                                className="px-3 py-1.5 rounded-lg text-sm font-bold bg-green-600 text-white disabled:opacity-50">まとめて承認</button>
                                            <button type="button" disabled={busy} onClick={() => handleDecideGroup(items, PAID_LEAVE_DECISION.REJECTED)}
                                                className="px-3 py-1.5 rounded-lg text-sm font-bold border border-red-300 text-red-600 disabled:opacity-50">まとめて却下</button>
                                            {groupToggle(entry.key)}
                                        </div>
                                    </div>
                                    {first.reason && <p className="text-xs text-slate-500 mt-1">理由：{first.reason}</p>}
                                    {openGroups.has(entry.key) && <ul className="space-y-2 mt-2">{items.map(renderQueueItem)}</ul>}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}

            <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="flex flex-wrap items-center gap-3 p-4 border-b border-slate-100">
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="申請の状態で絞り込む" className={inputClass}>
                        <option value="">すべての状態</option>
                        {Object.values(PAID_LEAVE_REQUEST_STATUS).map(s => <option key={s} value={s}>{PAID_LEAVE_REQUEST_STATUS_LABEL[s]}</option>)}
                    </select>
                    <span className="text-xs text-slate-400">取得日が {addDays(today, -400)} 以後の申請</span>
                    <button type="button" onClick={handleExportAll} disabled={isExporting || shownUnits.length === 0}
                        className="ml-auto px-3 py-1.5 rounded-lg text-sm font-bold border border-blue-200 text-blue-700 disabled:opacity-50 flex items-center gap-1">
                        {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText size={16} aria-hidden="true" />}
                        表示中の申請書をまとめて出す（{shownUnits.length} 枚）
                    </button>
                </div>
                {shown.length === 0 ? (
                    <p className="px-4 py-8 text-center text-slate-400 font-bold">該当する申請はありません</p>
                ) : (
                    <ul className="divide-y divide-slate-100">
                        {shownEntries.map(entry => {
                            if (entry.type === 'item') return renderRequest(entry.item);
                            const printable = entry.items.find(isLeaveFormPrintable);
                            // 取得日の新しい順に並んでいるので、見出しは古い日から新しい日へ
                            const items = [...entry.items].sort((a, b) => (a.leave_date < b.leave_date ? -1 : 1));
                            const summary = summarizeLeaveGroup(items, r => r.leave_date, r => r.status, r => r.days);
                            const first = items[0];
                            return (
                                <li key={entry.key} className="px-4 py-2.5 text-sm bg-slate-50/60">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-slate-800 min-w-[7rem]">{names.get(first.worker_id) || `#${first.worker_id}`}</span>
                                        <span className="font-bold text-slate-700">{formatLeaveRange(summary.from, summary.to)}</span>
                                        <span className="font-bold text-slate-700">有給 {formatDays(summary.days)} 日</span>
                                        <span className="text-xs font-bold text-slate-500">{formatGroupCounts(summary.counts, PAID_LEAVE_REQUEST_STATUS_LABEL)}</span>
                                        <span className="text-xs text-slate-400">{requestOriginText(first)}・期間でまとめて申請</span>
                                        <div className="ml-auto flex gap-2">{printable && printButton(printable)}{groupToggle(entry.key)}</div>
                                    </div>
                                    {openGroups.has(entry.key) && <ul className="mt-2 border-t border-slate-100 divide-y divide-slate-100">{items.map(r => renderRequest(r, true))}</ul>}
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>
        </div>
    );
};
