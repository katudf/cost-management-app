import React from 'react';
import { CheckCircle2, Clock, Loader2 } from 'lucide-react';

const STYLE = {
    overtime: { card: 'border-amber-200', header: 'bg-amber-500', body: 'bg-amber-50', Icon: Clock },
    allowance: { card: 'border-indigo-200', header: 'bg-indigo-500', body: 'bg-indigo-50', Icon: CheckCircle2 },
};

const OvertimeDetail = ({ approval: a }) => (
    <>
        <div className="text-xs font-black text-orange-600 mt-0.5">
            {Number(a.requested_early_hours) > 0
                ? `時間外 ${Number(a.requested_hours).toFixed(1)}H（うち早出 ${Number(a.requested_early_hours).toFixed(1)}H・残業 ${Math.max(0, Number(a.requested_hours) - Number(a.requested_early_hours)).toFixed(1)}H）`
                : `残業 ${Number(a.requested_hours).toFixed(1)}H`}
        </div>
        {a.reason && (
            <div className="text-[11px] text-slate-600 mt-1 bg-slate-50 rounded px-2 py-1 break-words">
                {a.reason}
            </div>
        )}
    </>
);

const AllowanceDetail = ({ approval: a }) => (
    <div className="text-xs font-black text-indigo-600 mt-0.5 break-words">
        作業手当: {(a.task_names || []).map(name => {
            const hours = a.task_hours?.[name];
            return hours != null ? `${name} ${hours.toFixed(1)}h` : name;
        }).join('、')}
    </div>
);

/**
 * 承認待ちの一覧。kind は 'overtime'（時間外）か 'allowance'（作業手当）。
 */
export default function PendingApprovalList({ kind, title, approvals, projects, approvingId, onApprove }) {
    const { card, header, body, Icon } = STYLE[kind];
    return (
        <div className={`bg-white border ${card} rounded-2xl shadow-sm overflow-hidden mb-2`}>
            <div className={`${header} px-4 py-3 flex gap-2 items-center text-white shadow-sm`}>
                <Icon className="shrink-0 w-5 h-5" />
                <h3 className="font-bold text-sm">{title}（{approvals.length}件）</h3>
            </div>
            <div className={`p-3 flex flex-col gap-2 ${body}`}>
                {approvals.map(a => {
                    const proj = projects.find(p => p.id === Number(a.project_id));
                    return (
                        <div key={a.id} className={`bg-white border ${card} rounded-xl p-3 flex items-center justify-between gap-3`}>
                            <div className="min-w-0 flex-1">
                                <div className="text-xs font-bold text-slate-800 truncate">{a.worker_name}</div>
                                <div className="text-[11px] text-slate-500 font-medium truncate">
                                    {a.date} ・ {proj?.name || '現場'}
                                </div>
                                {kind === 'overtime' ? <OvertimeDetail approval={a} /> : <AllowanceDetail approval={a} />}
                            </div>
                            <button
                                onClick={() => onApprove(a.id)}
                                disabled={approvingId === a.id}
                                className="shrink-0 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-bold text-sm px-4 py-2 rounded-lg transition active:scale-95 flex items-center gap-1"
                            >
                                {approvingId === a.id
                                    ? <Loader2 className="w-4 h-4 animate-spin" />
                                    : <CheckCircle2 className="w-4 h-4" />}
                                承認
                            </button>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
