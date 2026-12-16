import React, { useState, useEffect, useMemo } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { useToast } from '../Toast';
import { EMPLOYMENT_TYPE_LABEL, PAID_LEAVE_GRANT_STATUS, PAID_LEAVE_REQUEST_STATUS } from '../../utils/constants';
import { isResigned } from '../../utils/resignation';
import { formatDays } from '../../utils/paidLeaveUtils';
import {
    buildPaidLeaveLedger, ledgerYears, formatLedgerDate, LEDGER_SOURCE_LABEL, LEDGER_HEADERS, LEDGER_OVERLAP_NOTE, ledgerTakenText,
} from '../../utils/paidLeaveLedger';
import { fetchPaidLeaveRequests } from '../../hooks/usePaidLeave';
import { loadChunk } from '../../utils/chunkLoad';

const ALL_YEARS = '';
const selectClass = 'border border-slate-200 rounded-lg px-2 py-1.5 text-sm font-bold text-slate-700 outline-none focus:border-blue-500 bg-white';

/**
 * 年次有給休暇管理簿（docs/specs/paid-leave.md §4.1「管理簿」）。社員・基準日の年を選んで見る。Excel は全員分（1 人 1 シート）
 * @param {{ employees: Array<object>, grants: Array, adjustments: Array, balances: Array, today: string }} props
 */
export default function PaidLeaveLedger({ employees, grants, adjustments, balances, today }) {
    const { showToast } = useToast();
    const [requests, setRequests] = useState(null);
    const [workerId, setWorkerId] = useState('');
    const [year, setYear] = useState(ALL_YEARS);
    const [isExporting, setIsExporting] = useState(false);

    // 取得日は承認済みの申請から（取り消し・却下・取り下げは取得していないので入れない）
    useEffect(() => {
        let active = true;
        fetchPaidLeaveRequests({ statuses: [PAID_LEAVE_REQUEST_STATUS.APPROVED] })
            .then(rows => { if (active) setRequests(rows); })
            .catch(error => {
                console.error('管理簿の取得日の読み込みエラー:', error);
                showToast('管理簿の取得日を読み込めませんでした', 'error');
                if (active) setRequests([]);
            });
        return () => { active = false; };
    }, [showToast]);

    const years = useMemo(() => ledgerYears(grants), [grants]);
    const yearNum = year === ALL_YEARS ? null : Number(year);
    // 確定した付与がある社員（退職した人も残す。管理簿は退職後も保存するため）
    const ledgerWorkers = useMemo(() => {
        const withGrants = new Set((grants || []).filter(g => g.status === PAID_LEAVE_GRANT_STATUS.CONFIRMED).map(g => g.worker_id));
        return (employees || []).filter(w => withGrants.has(w.id));
    }, [employees, grants]);
    const selected = ledgerWorkers.find(w => String(w.id) === String(workerId)) || ledgerWorkers[0] || null;

    const ledger = useMemo(() => (selected && requests
        ? buildPaidLeaveLedger({ worker: selected, grants, adjustments, balances, requests, today, year: yearNum })
        : null), [selected, grants, adjustments, balances, requests, today, yearNum]);

    const handleExport = async () => {
        if (!requests) return;
        setIsExporting(true);
        try {
            const ledgers = ledgerWorkers
                .map(worker => buildPaidLeaveLedger({ worker, grants, adjustments, balances, requests, today, year: yearNum }))
                .filter(l => l.periods.length > 0);
            if (ledgers.length === 0) {
                showToast('出力する付与の記録がありません', 'error');
                return;
            }
            const { exportPaidLeaveLedgerToExcel } = await loadChunk(() => import('../../utils/paidLeaveLedgerExport'));
            exportPaidLeaveLedgerToExcel(ledgers, { exportedAt: today.replace(/-/g, '/'), year: yearNum });
        } catch (error) {
            console.error('管理簿の Excel 出力エラー:', error);
            showToast('管理簿の Excel を作れませんでした', 'error');
        } finally {
            setIsExporting(false);
        }
    };

    if (ledgerWorkers.length === 0) {
        return <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-400">付与の記録がある社員がいません</div>;
    }

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-slate-100">
                <label className="flex items-center gap-2 text-sm text-slate-600">
                    社員
                    <select value={selected?.id ?? ''} onChange={e => setWorkerId(e.target.value)} className={selectClass} aria-label="管理簿の社員">
                        {ledgerWorkers.map(w => (
                            <option key={w.id} value={w.id}>{w.name}{isResigned(w.resignation_date) ? '（退職）' : ''}</option>
                        ))}
                    </select>
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-600">
                    基準日の年
                    <select value={year} onChange={e => setYear(e.target.value)} className={selectClass} aria-label="基準日の年">
                        <option value={ALL_YEARS}>すべて</option>
                        {years.map(y => <option key={y} value={y}>{y} 年</option>)}
                    </select>
                </label>
                <button
                    type="button"
                    onClick={handleExport}
                    disabled={!requests || isExporting}
                    className="ml-auto flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                    {isExporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                    Excel（全員分・1 人 1 シート）
                </button>
            </div>

            {!ledger ? (
                <div className="p-8 text-center text-slate-400"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" /> 読み込み中...</div>
            ) : (
                <div className="p-4 space-y-3">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
                        <span className="text-base font-bold text-slate-800">{ledger.name}</span>
                        <span>入社日 {ledger.hireDate ? formatLedgerDate(ledger.hireDate) : '未入力'}</span>
                        <span>{EMPLOYMENT_TYPE_LABEL[ledger.employmentType] || '雇用区分 未設定'}</span>
                        {ledger.resignationDate && <span className="text-red-700 font-bold">退職日 {formatLedgerDate(ledger.resignationDate)}</span>}
                    </div>
                    <p className="text-xs text-slate-500">
                        取得日は基準日から 1 年の間に取った承認済みの有給です（今日より後の日は「予定」で、取得日数には入れません）。残日数・消えた日数は今日（{formatLedgerDate(today)}）の時点で、古い付与分から引いた結果です。
                    </p>
                    {ledger.periods.length === 0 ? (
                        <div className="p-6 text-center text-slate-400 text-sm">この年の付与はありません</div>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm border border-slate-200">
                                <thead className="bg-slate-50 text-xs text-slate-600">
                                    <tr>
                                        {LEDGER_HEADERS.map(h => (
                                            <th key={h} className="px-3 py-2 border border-slate-200 whitespace-pre-line text-center">{h}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {ledger.periods.map(p => (
                                        <tr key={p.grantId} className="align-top">
                                            <td className="px-3 py-2 border border-slate-200 whitespace-nowrap font-bold text-slate-800">{formatLedgerDate(p.grantDate)}</td>
                                            <td className="px-3 py-2 border border-slate-200 whitespace-nowrap">{p.obligationTarget ? formatLedgerDate(p.periodEnd) : <span className="text-slate-400">対象外</span>}</td>
                                            <td className="px-3 py-2 border border-slate-200 whitespace-nowrap">{formatLedgerDate(p.expiresOn)}</td>
                                            <td className="px-3 py-2 border border-slate-200">
                                                <span className="whitespace-nowrap">{LEDGER_SOURCE_LABEL[p.source] || p.source}</span>
                                                {p.overlapsOther && <span className="block text-[11px] text-amber-700 mt-1">{LEDGER_OVERLAP_NOTE}</span>}
                                            </td>
                                            <td className="px-3 py-2 border border-slate-200 text-right">{formatDays(p.grantedDays)}</td>
                                            <td className="px-3 py-2 border border-slate-200 text-right">{p.adjustedDays ? `${p.adjustedDays > 0 ? '+' : '−'}${formatDays(Math.abs(p.adjustedDays))}` : ''}</td>
                                            <td className={`px-3 py-2 border border-slate-200 text-right font-bold ${p.obligationTarget && p.takenDays < 5 ? 'text-amber-700' : ''}`}>{formatDays(p.takenDays)}</td>
                                            <td className="px-3 py-2 border border-slate-200 whitespace-pre-line text-slate-700">{ledgerTakenText(p) || <span className="text-slate-400">なし</span>}</td>
                                            <td className="px-3 py-2 border border-slate-200 text-right">{p.remainingDays === null ? '' : formatDays(p.remainingDays)}</td>
                                            <td className="px-3 py-2 border border-slate-200 text-right">{p.expiredDays ? formatDays(p.expiredDays) : ''}</td>
                                            <td className="px-3 py-2 border border-slate-200 text-right">{p.resignedDays ? formatDays(p.resignedDays) : ''}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
