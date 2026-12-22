import React from 'react';
import { X } from 'lucide-react';
import QuarterTimeSelect from './QuarterTimeSelect';

/**
 * 作業項目の時間帯 1 つ（開始・終了・翌日・削除と、計算した時間）。
 * onChange には項目名（start_time / end_time / is_overnight）と値を渡す。
 */
export default function TimeSlotRow({ slot, calc, isFirst, canRemove, onChange, onRemove }) {
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
                <div className="flex-1">
                    {isFirst && <label className="block text-[10px] font-bold text-slate-400 mb-1">開始</label>}
                    <QuarterTimeSelect value={slot.start_time} label="開始時刻"
                        onChange={(v) => onChange('start_time', v)} />
                </div>
                <span className={`text-slate-400 font-black text-lg ${isFirst ? 'mt-5' : ''}`}>〜</span>
                <div className="flex-1">
                    {isFirst && <label className="block text-[10px] font-bold text-slate-400 mb-1">終了</label>}
                    <QuarterTimeSelect value={slot.end_time} label="終了時刻"
                        onChange={(v) => onChange('end_time', v)} />
                </div>
                <div className={`flex flex-col justify-center ${isFirst ? 'mt-5' : ''}`}>
                    <label className="flex items-center gap-1 bg-white border-2 border-slate-200 px-2 h-12 rounded-xl cursor-pointer hover:bg-slate-50 transition">
                        <input type="checkbox" checked={slot.is_overnight || false} onChange={(e) => onChange('is_overnight', e.target.checked)} className="w-4 h-4 text-blue-600 cursor-pointer" />
                        <span className="text-[10px] font-bold text-slate-500 whitespace-nowrap leading-none">翌日</span>
                    </label>
                </div>
                {/* 削除ボタン（スロットが2つ以上の場合のみ） */}
                {canRemove && (
                    <button onClick={onRemove}
                        aria-label="この時間帯を削除" title="この時間帯を削除"
                        className={`w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition shrink-0 ${isFirst ? 'mt-5' : ''}`}>
                        <X size={16} />
                    </button>
                )}
            </div>
            {/* このスロットの計算結果バッジ */}
            {calc.has_input && (
                <div className="flex items-center gap-1.5 ml-1 flex-wrap">
                    <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">実働 {calc.netWorkHours.toFixed(1)}h</span>
                    {calc.earlyOvertimeHours > 0 && <span className="text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">早出 {calc.earlyOvertimeHours.toFixed(1)}h</span>}
                    {calc.earlyUnapprovedHours > 0 && <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded">早出（要承認） {calc.earlyUnapprovedHours.toFixed(1)}h</span>}
                    {calc.lateOvertimeHours - (calc.earlyUnapprovedHours || 0) > 0.001 && <span className="text-[10px] font-bold text-orange-600 bg-orange-50 border border-orange-200 px-2 py-0.5 rounded">残業 {(calc.lateOvertimeHours - (calc.earlyUnapprovedHours || 0)).toFixed(1)}h</span>}
                    {calc.breakMinutes > 0 && <span className="text-[10px] font-bold text-slate-400 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">休憩{calc.breakMinutes}分控除</span>}
                </div>
            )}
        </div>
    );
}
