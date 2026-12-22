import React from 'react';
import { AlertCircle, Clock, X } from 'lucide-react';
import QuarterTimeSelect from './QuarterTimeSelect';

/**
 * 会社出発時間の入力（遠方の現場の早出。その日の最初の現場のときだけ出す）。
 * target は出発の基準。isTargetActual なら工事基本設定の実際の出発時間、そうでなければ目安。
 * calc は calculateDepartureHours の結果。
 */
export default function DepartureCard({ value, onChange, target, isTargetActual, isBeforeTarget, firstStart, calc }) {
    return (
        <div className="bg-white rounded-2xl shadow-sm border border-sky-200 overflow-hidden">
            <div className="bg-sky-50 px-4 py-3 border-b border-sky-100 flex items-center gap-2">
                <Clock size={16} className="text-sky-600" />
                <h3 className="font-bold text-sky-800 text-sm leading-snug">会社出発時間（早出の時のみ記入）</h3>
            </div>
            <div className="p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <div className="flex-1">
                        <QuarterTimeSelect value={value} label="会社出発時間"
                            onChange={(v) => onChange(v || '')} />
                    </div>
                    {target && value !== target && (
                        <button
                            type="button"
                            onClick={() => onChange(target)}
                            className="shrink-0 h-12 px-3 rounded-xl border-2 border-sky-200 bg-white text-sky-700 text-xs font-bold hover:bg-sky-50 transition"
                        >
                            {isTargetActual ? '出発時間を入れる' : '目安を入れる'}
                        </button>
                    )}
                    {value && (
                        <button
                            type="button"
                            onClick={() => onChange('')}
                            aria-label="会社出発時間を消す"
                            title="会社出発時間を消す"
                            className="shrink-0 w-10 h-12 flex items-center justify-center rounded-xl text-slate-400 hover:text-red-500 hover:bg-red-50 transition"
                        >
                            <X size={16} />
                        </button>
                    )}
                </div>
                <p className="text-[11px] text-slate-500 font-medium">
                    {target ? `${isTargetActual ? '出発時間' : '目安'} ${target}（会社出発）。` : ''}
                    会社（集合場所）を出た時刻を入れます。
                </p>
                {value && firstStart && calc.travelHours > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">移動 {calc.travelHours.toFixed(1)}h</span>
                        {calc.earlyOkHours > 0 && <span className="text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">早出 {calc.earlyOkHours.toFixed(1)}h</span>}
                        {calc.earlyUnapprovedHours > 0 && <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded">早出（要承認） {calc.earlyUnapprovedHours.toFixed(1)}h</span>}
                    </div>
                )}
                {isBeforeTarget && (
                    <p className="text-xs font-bold text-orange-600 flex items-center gap-1">
                        <AlertCircle size={14} className="shrink-0" /> {isTargetActual ? '決められた出発時間' : '目安'}より早い出発です。{target}より前の分は職長の承認が必要です。
                    </p>
                )}
            </div>
        </div>
    );
}
