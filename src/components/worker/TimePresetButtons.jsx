import React from 'react';
import { buildTimePresets } from './timePresets';

/**
 * 時刻のワンタップ入力（定時・午前・午後・前の続き）。押すと開始・終了をまとめて入れる。
 * docs/roadmap.md P1-4。タップ領域は 44px 以上。
 */
export default function TimePresetButtons({ seasonConfig, previousEnd, onApply, currentStart, currentEnd }) {
    const presets = buildTimePresets(seasonConfig, previousEnd);
    return (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="時刻をまとめて入れる">
            {presets.map(p => {
                const active = currentStart === p.start && currentEnd === p.end;
                return (
                    <button
                        key={p.key}
                        type="button"
                        onClick={() => onApply(p.start, p.end)}
                        aria-pressed={active}
                        title={`${p.label}（${p.hint}）を入れる`}
                        className={`min-h-[44px] px-3 rounded-xl border-2 text-sm font-bold flex flex-col items-center justify-center leading-tight transition ${active
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white border-blue-100 text-blue-700 hover:bg-blue-50 active:bg-blue-100'}`}
                    >
                        {p.label}
                        <span className={`text-[10px] font-medium ${active ? 'text-blue-100' : 'text-slate-400'}`}>{p.hint}</span>
                    </button>
                );
            })}
        </div>
    );
}
