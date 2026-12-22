import React from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * その日の休憩設定。休憩を短縮した・取らなかった時間帯だけ変える。
 * durations は実際に使う休憩（分）、defaultDurations は標準の休憩。
 */
export default function BreakSettingsPanel({ breaks, durations, defaultDurations, expanded, onToggle, disabled, onChange }) {
    return (
        <section className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-3" aria-label="休憩設定">
            <button type="button" aria-expanded={expanded} aria-controls="worker-break-settings-panel"
                onClick={onToggle}
                className="w-full flex items-center justify-between gap-3 text-left">
                <span className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-black text-amber-900 shrink-0">休憩設定</span>
                    <span className="text-[10px] font-bold text-amber-700 truncate">
                        {durations.every((duration, index) => duration === defaultDurations[index])
                            ? '標準設定'
                            : '変更あり'}
                    </span>
                </span>
                <ChevronDown size={18} aria-hidden="true"
                    className={`shrink-0 text-amber-800 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            </button>
            {expanded && (
                <div id="worker-break-settings-panel" className="pt-3">
                    <p className="text-[11px] text-amber-800 mb-3">休憩を短縮・取らなかった時間帯だけ変更してください。</p>
                    <div className="space-y-2">
                        {breaks.map((brk, index) => {
                            const standard = brk.e - brk.s;
                            const shortDuration = Math.floor((standard / 2) / 15) * 15;
                            const options = [...new Set([standard, shortDuration, 0])];
                            const labels = ['10時休憩', '昼休憩', '15時休憩'];
                            return (
                                <div key={`${brk.s}-${brk.e}`} className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-bold text-slate-700 w-20 shrink-0">{labels[index]}</span>
                                    <div className="flex gap-1.5 flex-1">
                                        {options.map(duration => {
                                            const selected = durations[index] === duration;
                                            const label = duration === 0 ? '取得なし' : duration === standard ? `通常 ${duration}分` : `${duration}分`;
                                            return (
                                                <button key={duration} type="button"
                                                    disabled={disabled}
                                                    aria-label={`${labels[index]}を${label}に設定`}
                                                    aria-pressed={selected}
                                                    onClick={() => onChange(index, duration)}
                                                    className={`flex-1 min-h-10 px-2 rounded-lg border text-[11px] font-bold transition disabled:opacity-50 ${selected ? 'bg-amber-600 border-amber-600 text-white shadow-sm' : 'bg-white border-amber-200 text-slate-600 hover:bg-amber-100'}`}>
                                                    {label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </section>
    );
}
