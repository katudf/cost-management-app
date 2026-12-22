import React from 'react';
import { Minus, Plus } from 'lucide-react';
import { PROGRESS_STAGES, PROGRESS_STEP, normalizeProgress, nudgeProgress } from './progressSteps';

/**
 * 職長の進捗率の入力。段階のボタンで選び、間の値は「−」「＋」で 5% ずつ直す（docs/roadmap.md P2-4 / F-6）。
 * スライダーは、画面を送る指が触れただけで値が変わるため使わない。タップ領域は 44px 以上。
 * 続けて押しても iPhone がダブルタップとみなして画面を拡大しないよう、ボタンに touch-manipulation を付ける。
 * @param {object} props
 * @param {string} props.taskName 作業項目の名前（読み上げ用）
 * @param {number|null|undefined} props.value 今の入力
 * @param {number|null|undefined} props.savedValue 会社に記録されている値。分からないときは undefined
 * @param {(value: number) => void} props.onChange 値が変わるときだけ呼ぶ
 */
export default function ProgressStepInput({ taskName, value, savedValue, onChange }) {
    const current = normalizeProgress(value);
    const saved = savedValue === undefined ? current : normalizeProgress(savedValue);
    const change = (next) => { if (next !== current) onChange(next); };
    const nudgeButton = (direction, label, Icon) => (
        <button
            type="button"
            onClick={() => change(nudgeProgress(current, direction))}
            disabled={direction > 0 ? current >= 100 : current <= 0}
            aria-label={`${taskName}の進捗率を${PROGRESS_STEP}%${label}`}
            title={`${PROGRESS_STEP}%${label}`}
            className="touch-manipulation w-11 h-11 flex items-center justify-center rounded-xl border-2 border-green-200 bg-white text-green-700 hover:bg-green-50 active:bg-green-100 disabled:opacity-30 transition"
        >
            <Icon size={20} aria-hidden="true" />
        </button>
    );

    return (
        <div className="mt-2 pt-4 border-t border-slate-100" role="group" aria-label={`${taskName}の進捗率`}>
            <div className="flex justify-between items-center gap-2 mb-2">
                <div>
                    <div className="text-xs font-bold text-green-700">現在の進捗率</div>
                    {saved !== current && <div className="text-xs font-bold text-orange-600">未送信<span className="inline-block whitespace-nowrap">（前回 {saved}%）</span></div>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    {nudgeButton(-1, '下げる', Minus)}
                    <span role="status" className="w-14 text-center text-lg font-black text-green-700 tabular-nums">{current}%</span>
                    {nudgeButton(1, '上げる', Plus)}
                </div>
            </div>
            <div className="grid grid-cols-5 gap-1">
                {PROGRESS_STAGES.map(({ value: stage, label }) => {
                    const active = current === stage;
                    return (
                        <button
                            key={stage}
                            type="button"
                            onClick={() => change(stage)}
                            aria-pressed={active}
                            className={`touch-manipulation min-h-[48px] rounded-xl border-2 flex flex-col items-center justify-center leading-tight transition ${active
                                ? 'bg-green-600 border-green-600 text-white'
                                : 'bg-white border-green-100 text-green-700 hover:bg-green-50 active:bg-green-100'}`}
                        >
                            <span className="text-[11px] font-bold whitespace-nowrap">{label}</span>
                            <span className={`text-[10px] font-medium ${active ? 'text-green-100' : 'text-slate-500'}`}>{stage}%</span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}
