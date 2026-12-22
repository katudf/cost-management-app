import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useProjectLedgerCosts } from '../../hooks/useProjectLedgerCosts';
import { calcGrossProfit } from '../../utils/grossProfit';
import { PROJECT_STATUS } from '../../utils/constants';

const yen = (value) => `${value < 0 ? '-' : ''}¥${Math.abs(Math.round(value)).toLocaleString()}`;

/** 粗利に入っていないもの・気をつけることの一覧 */
const buildNotes = ({ project, summaryData, ledger, result, unreportedCount }) => [
    ledger.count === 0 && (project.project_code
        ? `仕入先台帳に工事コード「${project.project_code}」の行が無いため、材料費が入っていません。`
        : '工事コードが未入力のため、材料費が入っていません。工事基本設定で入れると、仕入先台帳の行が紐付きます。'),
    ledger.unknownCount > 0 && `仕入先台帳に金額の無い行が${ledger.unknownCount}件あります。`,
    unreportedCount > 0 && `日報の無い作業項目が${unreportedCount}件あり、その労務費は入っていません。`,
    result.isOutsourceExcluded && `仕入先台帳の外注費 ${yen(ledger.outsourceCost)} は、協力業者費と二重にならないよう入れていません。`,
    project.status !== PROJECT_STATUS.COMPLETED && summaryData.totalActual > 0 && '工事が終わるまでは、これから出る原価は入っていません。',
].filter(Boolean);

/**
 * 現場の粗利（契約金額 − これまでの原価）。docs/design.md「粗利」
 * 管理者・事務だけの画面で使う（契約金額は DB でも管理者・事務しか読めない）。
 */
export default function GrossProfitPanel({ project, summaryData }) {
    const { ledger, error } = useProjectLedgerCosts(project.id);
    if (summaryData.isDetailMissing) return null;

    const contractAmount = project.contract_amount ?? null;
    const unreportedCount = summaryData.items.filter(i => i.status === 'unreported').length;
    const result = ledger && calcGrossProfit({
        contractAmount,
        laborCost: summaryData.laborCost,
        subcontractorCost: summaryData.subcontractorCost,
        ledger,
    });
    const notes = result ? buildNotes({ project, summaryData, ledger, result, unreportedCount }) : [];

    const reason = error ? '仕入先台帳を読み込めなかったため、粗利を計算できません。画面を読み込み直してください。'
        : !result ? '計算しています…'
            : contractAmount == null ? '工事基本設定で契約金額を入れると、粗利を計算します。'
                : !result.hasCost ? '原価がまだ無いため計算できません。'
                    : null;

    const rows = result ? [
        ['労務費', summaryData.laborCost],
        ['協力業者費', result.subcontractTotal],
        ['材料費・経費（仕入先台帳）', ledger.materialCost],
    ] : [];

    return (
        <section aria-label="粗利" className="mb-8 p-6 rounded-2xl border border-slate-200 bg-white">
            <h2 className="text-sm font-bold text-slate-700 mb-4">粗利（契約金額 − これまでの原価、税抜）</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div>
                    <div className="text-xs font-bold text-slate-500 mb-1">契約金額</div>
                    <div className={`text-2xl font-black ${contractAmount == null ? 'text-slate-400' : 'text-slate-800'}`}>
                        {contractAmount == null ? '未入力' : yen(contractAmount)}
                    </div>
                </div>
                <div>
                    <div className="text-xs font-bold text-slate-500 mb-1">これまでの原価</div>
                    <div className={`text-2xl font-black ${result ? 'text-slate-800' : 'text-slate-400'}`}>{result ? yen(result.totalCost) : '―'}</div>
                    <dl className="mt-2 text-xs text-slate-600">
                        {rows.map(([label, value]) => (
                            <div key={label} className="flex justify-between gap-2 py-0.5">
                                <dt>{label}</dt><dd className="font-bold tabular-nums">{yen(value)}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
                <div>
                    <div className="text-xs font-bold text-slate-500 mb-1">粗利</div>
                    {reason ? (
                        <>
                            <div className="text-2xl font-black text-slate-400">―</div>
                            <div className="text-xs text-slate-500 mt-1">{reason}</div>
                        </>
                    ) : (
                        <div className={`text-2xl font-black ${result.profit < 0 ? 'text-red-600' : 'text-green-600'}`}>
                            {yen(result.profit)}
                            {result.rate != null && <span className="text-sm font-bold ml-2">（{result.rate.toFixed(1)}%）</span>}
                        </div>
                    )}
                </div>
            </div>
            {notes.length > 0 && (
                <ul className="mt-4 pt-3 border-t border-slate-100 space-y-1">
                    {notes.map(note => (
                        <li key={note} className="text-xs text-amber-800 flex items-start gap-1.5">
                            <AlertTriangle size={14} className="shrink-0 mt-px text-amber-500" aria-hidden="true" />{note}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
