import React from 'react';
import { AlertCircle, Clock } from 'lucide-react';
import { calculateNinku } from '../../utils/workTimeUtils';

/**
 * 本日サマリー（入力済みの現場の数・合計時間・合計人工・承認待ちの件数）。
 * totalHours は、入力中の時間とほかの現場の実績の合計。
 */
export default function DailySummaryCard({ records, totalHours, date, approvalsWaiting }) {
    const enteredCount = new Set(records.map(r => r.project_id)).size;
    const totalNinku = calculateNinku(totalHours, date);

    return (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden mb-2">
            <div className="bg-blue-600 px-4 py-3 flex gap-2 items-center text-white shadow-sm">
                <Clock className="shrink-0 w-5 h-5" /><h3 className="font-bold text-sm">本日サマリー</h3>
            </div>
            <div className="p-4 bg-slate-50 flex flex-col gap-3">
                <div className="grid grid-cols-3 gap-3">
                    <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                        <div className="text-[10px] font-bold text-slate-500 mb-1">入力済み現場</div>
                        <div className="text-2xl font-black text-blue-600">{enteredCount}</div>
                    </div>
                    <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                        <div className="text-[10px] font-bold text-slate-500 mb-1">合計時間</div>
                        <div className="text-2xl font-black text-blue-600">{totalHours.toFixed(1)}</div>
                    </div>
                    <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center">
                        <div className="text-[10px] font-bold text-slate-500 mb-1">合計人工</div>
                        <div className="text-2xl font-black text-blue-600">{totalNinku.toFixed(2)}</div>
                    </div>
                </div>
                {enteredCount === 0 && (
                    <div className="text-xs font-bold text-slate-400 text-center">この日はまだ入力がありません</div>
                )}
                {approvalsWaiting > 0 && (
                    <div className="flex items-center gap-1.5 bg-orange-50 border border-orange-200 rounded-lg px-3 py-2 text-xs font-bold text-orange-700">
                        <AlertCircle size={14} className="shrink-0" /> 承認待ちが{approvalsWaiting}件あります
                    </div>
                )}
            </div>
        </div>
    );
}
