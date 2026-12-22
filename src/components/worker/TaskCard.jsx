import React from 'react';
import { Clock, GripVertical, PlusCircle } from 'lucide-react';
import ProgressStepInput from './ProgressStepInput';
import TimePresetButtons from './TimePresetButtons';
import TimeSlotRow from './TimeSlotRow';
import { presetTargetSlot } from './timePresets';

/**
 * 作業項目 1 つの入力欄（作業時間・作業手当・メモ・職長の進捗）。見出しの長押しで並び替える。
 * task は calculateTasksWithHours の 1 件（slotCalcs[i] は time_slots[i] の計算結果）。
 * actions: updateTaskField / updateSlotField / applyTimePreset / addTimeSlot / removeTimeSlot / handleTaskHandlePointerDown
 */
export default function TaskCard({ task, seasonConfig, previousEnd, isForeman, isDragging, isDragOver, actions }) {
    const presetTarget = presetTargetSlot(task);

    return (
        <div
            data-task-tile-id={String(task.id)}
            className={`bg-white rounded-2xl shadow-sm border overflow-hidden transition-shadow ${
                isDragging
                    ? 'border-emerald-400 shadow-lg opacity-70 scale-[0.99]'
                    : isDragOver
                        ? 'border-emerald-400 ring-2 ring-emerald-200'
                        : 'border-slate-200'
            }`}
        >
            <div className="bg-slate-50 p-4 border-b border-slate-100 flex justify-between items-center">
                <h3
                    role="button"
                    tabIndex={0}
                    aria-label={`${task.name}：長押しでドラッグして並び替え`}
                    title="長押ししてドラッグすると並び替えできます"
                    onPointerDown={(e) => actions.handleTaskHandlePointerDown(e, task.id)}
                    onContextMenu={(e) => e.preventDefault()}
                    className="font-bold text-slate-800 leading-snug flex items-center gap-1.5 select-none cursor-grab active:cursor-grabbing flex-1 min-w-0"
                    style={{ touchAction: 'none' }}
                >
                    <GripVertical size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="min-w-0">{task.name}</span>
                </h3>
                {task.has_any_input && (
                    <span className="text-sm font-black text-emerald-600 shrink-0 ml-2">{task.total_hours.toFixed(1)}h</span>
                )}
            </div>
            <div className="p-4 flex flex-col gap-3">
                {/* 時間帯リスト */}
                <label className="block text-xs font-bold text-slate-400 flex items-center gap-1">
                    <Clock size={12} /> 作業時間
                </label>
                <TimePresetButtons
                    seasonConfig={seasonConfig}
                    previousEnd={previousEnd}
                    currentStart={presetTarget?.start_time}
                    currentEnd={presetTarget?.end_time}
                    onApply={(start, end) => actions.applyTimePreset(task, start, end)}
                />

                {task.time_slots.map((slot, slotIdx) => (
                    <TimeSlotRow
                        key={slot.slot_id}
                        slot={slot}
                        calc={task.slotCalcs[slotIdx]}
                        isFirst={slotIdx === 0}
                        canRemove={task.time_slots.length > 1}
                        onChange={(field, value) => actions.updateSlotField(task.id, slot.slot_id, field, value)}
                        onRemove={() => actions.removeTimeSlot(task.id, slot.slot_id, slot.record_id)}
                    />
                ))}

                {/* 時間帯追加ボタン */}
                <button onClick={() => actions.addTimeSlot(task.id)}
                    className="w-full border-2 border-dashed border-blue-200 text-blue-500 hover:bg-blue-50 hover:border-blue-400 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition">
                    <PlusCircle size={14} /> 時間帯を追加
                </button>

                {/* 合計表示（複数スロットの場合） */}
                {task.has_any_input && task.time_slots.length > 1 && (
                    <div className="flex items-center gap-2 flex-wrap bg-emerald-50 border border-emerald-200 p-2 rounded-lg">
                        <span className="text-xs font-bold text-emerald-700">合計: {task.total_hours.toFixed(1)}h</span>
                        {task.total_overtime > 0 && (
                            <span className="text-xs font-bold text-orange-600">
                                （うち{[
                                    task.total_early > 0 ? `早出 ${task.total_early.toFixed(1)}h` : null,
                                    task.total_early_unapproved > 0 ? `早出（要承認） ${task.total_early_unapproved.toFixed(1)}h` : null,
                                    task.total_late - task.total_early_unapproved > 0.001 ? `残業 ${(task.total_late - task.total_early_unapproved).toFixed(1)}h` : null,
                                ].filter(Boolean).join('・')}）
                            </span>
                        )}
                    </div>
                )}

                {/* 作業手当 */}
                {task.has_any_input && (
                    <label className={`flex items-center gap-2 p-3 rounded-lg border-2 cursor-pointer transition select-none ${task.work_allowance ? 'bg-amber-50 border-amber-300' : 'bg-slate-50 border-slate-200 hover:bg-slate-100'}`}>
                        <input type="checkbox" checked={task.work_allowance || false}
                            onChange={(e) => actions.updateTaskField(task.id, 'work_allowance', e.target.checked)}
                            className="w-5 h-5 text-amber-500 accent-amber-500 cursor-pointer" />
                        <span className={`text-sm font-bold ${task.work_allowance ? 'text-amber-700' : 'text-slate-500'}`}>作業手当の対象</span>
                    </label>
                )}

                {/* メモ */}
                {task.has_any_input && (
                    <input type="text" placeholder="メモ（任意）" value={task.today_note || ''}
                        onChange={(e) => actions.updateTaskField(task.id, 'today_note', e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 p-3 rounded-lg text-sm outline-none focus:border-blue-400" />
                )}

                {/* 職長のみ進捗 */}
                {isForeman && (
                    <ProgressStepInput
                        taskName={task.name}
                        value={task.progress_percentage}
                        savedValue={task.saved_progress}
                        onChange={(value) => actions.updateTaskField(task.id, 'progress_percentage', value)}
                    />
                )}
            </div>
        </div>
    );
}
