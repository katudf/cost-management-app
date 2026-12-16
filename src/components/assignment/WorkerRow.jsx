import React from 'react';
import { SCHEDULE_TYPES } from '../../utils/constants';
import { isNonWorkingDay } from '../../utils/holidayUtils';
import { EMPTY_PENDING_LEAVE_LOOKUP, PENDING_LEAVE_STYLE } from '../../utils/paidLeaveUtils';

// 現場名の背景色の不透明度（60%）
const withBgAlpha = (color) => `color-mix(in srgb, ${color} 60%, transparent)`;

const shortenName = (name) => {
    if (!name) return '';
    return name.length > 6 ? name.substring(0, 6) : name;
};

/**
 * 作業員配置表の1行。
 * React.memo でメモ化し、ドラッグ選択中は対象行のみ再レンダリングされるよう
 * editCell / dragCells は「この行の作業員に関するもののみ」親から渡される
 * （rowEditCell / rowDragCells）。
 */
const WorkerRow = ({
    worker,
    widx,
    dateColumns,
    holidayMap,
    assignmentLookup,
    taskRecordLookup,
    projectMap,
    todayStr,
    rowEditCell,    // この行の作業員のeditCellのみ（それ以外はnull）
    rowDragCells,   // この行の作業員のドラッグ選択のみ（それ以外は空配列）
    isRowDragging,  // この行でドラッグ選択中か
    onCellMouseDown,
    onCellMouseEnter,
    onCellClick,
    onDropProject,  // (workerId, dateStr, projectId) => void
    pendingLeaveLookup = EMPTY_PENDING_LEAVE_LOOKUP, // 承認待ちの有給（buildPendingLeaveLookup）
}) => {
    return (
        <tr className={`${widx % 2 === 0 ? 'bg-white' : 'bg-slate-50'} assignment-row-hover`}>
            <td colSpan={2} className="sticky left-0 z-10 text-xs font-bold p-2 border border-slate-200 truncate"
                style={{ backgroundColor: widx % 2 === 0 ? 'white' : '#F8FAFC' }}
                title={worker.name}
            >
                <span className="text-slate-400 text-[10px] mr-1">{widx + 1}</span>
                {worker.name}
            </td>
            {dateColumns.map((col, i) => {
                const lookupKey = `${worker.id}_${col.dateStr}`;
                const cellAssignments = assignmentLookup[lookupKey] || [];
                const isPastDate = col.dateStr <= todayStr;
                const actualProjectIds = isPastDate ? (taskRecordLookup[lookupKey] || []) : [];
                const isHolidayOrWeekend = isNonWorkingDay(col.dow, holidayMap[col.dateStr]);
                const isToday = col.dateStr === todayStr;
                const isWeekStart = i > 0 && dateColumns[i - 1].weekIdx !== col.weekIdx;
                const isEditing = rowEditCell && (
                    rowEditCell.dragDates
                        ? rowEditCell.dragDates.includes(col.dateStr)
                        : rowEditCell.dateStr === col.dateStr
                );
                const isDragSelected = isRowDragging && rowDragCells.includes(col.dateStr);
                const isMultiRowSelected = !!rowEditCell && rowEditCell.workerIds && rowEditCell.workerIds.length > 1 && rowEditCell.dateStr === col.dateStr;

                // 過去日付の場合は日報実績を優先表示
                const displayItems = isPastDate && actualProjectIds.length > 0
                    ? actualProjectIds.map(pid => {
                        const pInfo = projectMap[pid];
                        return {
                            key: `actual-${pid}`,
                            displayName: shortenName(pInfo?.name || '不明'),
                            longName: pInfo?.name || '不明',
                            bgColor: pInfo?.color || '#94A3B8',
                            fullName: pInfo?.name || '不明',
                            isActual: true
                        };
                    })
                    : cellAssignments.map((a, ai) => {
                        const pInfo = a.projectId ? projectMap[a.projectId] : null;
                        const schedType = !a.projectId && a.title ? SCHEDULE_TYPES.find(s => s.title === a.title) : null;
                        // 下請け会社の予定人数（あれば「 3名」を添える）
                        const planned = a.planned_count != null && Number(a.planned_count) > 0 ? ` ${Number(a.planned_count)}名` : '';
                        const pending = pendingLeaveLookup.byAssignment.get(a.id);
                        return {
                            key: ai,
                            displayName: (a.title || shortenName(pInfo?.name || '')) + (pending ? '（申請中）' : '') + planned,
                            longName: (a.title || pInfo?.name || '') + (pending ? '（申請中）' : '') + planned,
                            bgColor: schedType?.color || pInfo?.color || '#94A3B8',
                            fullName: pending ? pending.tooltip : (pInfo?.name || a.title || '') + planned,
                            isActual: false,
                            isPending: !!pending,
                        };
                    }).concat((pendingLeaveLookup.ghosts[lookupKey] || []).map(g => ({
                        key: g.key,
                        displayName: g.title,
                        longName: g.title,
                        bgColor: SCHEDULE_TYPES.find(s => s.title === '有給')?.color || '#94A3B8',
                        fullName: `${g.tooltip}（配置表には承認されてから入ります）`,
                        isActual: false,
                        isPending: true,
                    })));

                return (
                    <td
                        key={i}
                        className={`border p-0 text-center align-middle cursor-pointer transition-all ${isDragSelected
                            ? 'border-blue-500 border-2 bg-blue-100'
                            : isEditing
                                ? 'border-blue-500 border-2 bg-blue-50'
                                : 'border-slate-200 hover:border-blue-300'
                            }`}
                        style={{
                            backgroundColor: isDragSelected ? '#DBEAFE' : isEditing ? '#EFF6FF' : isHolidayOrWeekend ? '#FEE2E24D' : isToday ? '#FEFCE8' : undefined,
                            overflow: 'hidden', maxWidth: 0, width: '48px', height: '1px',
                            ...(isWeekStart && !isDragSelected && !isEditing ? { borderLeft: '2px solid #64748B' } : {})
                        }}
                        onMouseDown={(e) => onCellMouseDown(e, worker.id, col.dateStr)}
                        onMouseEnter={() => onCellMouseEnter(worker.id, col.dateStr)}
                        onClick={(e) => {
                            if (!isRowDragging && rowDragCells.length <= 1 && !isMultiRowSelected) {
                                onCellClick(e, worker.id, col.dateStr);
                            }
                        }}
                        onDragOver={(e) => {
                            if (e.dataTransfer.types.includes('projectid')) {
                                e.preventDefault();
                                e.dataTransfer.dropEffect = 'copy';
                            }
                        }}
                        onDrop={(e) => {
                            const projectId = e.dataTransfer.getData('projectid');
                            if (projectId) {
                                e.preventDefault();
                                onDropProject(worker.id, col.dateStr, Number(projectId));
                            }
                        }}
                    >
                        {displayItems.length === 1 ? (
                            // 1日1件のときは工事名が分かりやすいよう最大2行で表示
                            <div className="h-full flex flex-col" style={{ overflow: 'hidden', minHeight: '28px' }}>
                                {displayItems.map((item) => (
                                    <div
                                        key={item.key}
                                        className={`flex-1 flex items-center justify-center text-[10px] leading-[12px] font-bold px-0.5 text-black text-center ${item.isActual ? 'border border-black/20' : ''}`}
                                        style={{
                                            background: item.isActual
                                                ? `repeating-linear-gradient(-45deg, rgba(255,255,255,0.2), rgba(255,255,255,0.2) 3px, transparent 3px, transparent 6px), ${withBgAlpha(item.bgColor)}`
                                                : withBgAlpha(item.bgColor),
                                            color: 'black',
                                            overflow: 'hidden',
                                            wordBreak: 'break-all',
                                            ...(item.isPending ? PENDING_LEAVE_STYLE : {})
                                        }}
                                        title={item.fullName + (item.isActual ? '（実績・編集不可）' : '')}
                                    >
                                        <span style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.longName}</span>
                                    </div>
                                ))}
                            </div>
                        ) : displayItems.length > 0 ? (
                            <div className="h-full flex flex-col" style={{ overflow: 'hidden', minHeight: '28px' }}>
                                {displayItems.map((item) => (
                                    <div
                                        key={item.key}
                                        className={`flex-1 flex items-center justify-center text-[9px] font-bold px-0.5 text-black text-center truncate ${item.isActual ? 'border border-black/20' : ''}`}
                                        style={{
                                            background: item.isActual
                                                ? `repeating-linear-gradient(-45deg, rgba(255,255,255,0.2), rgba(255,255,255,0.2) 3px, transparent 3px, transparent 6px), ${withBgAlpha(item.bgColor)}`
                                                : withBgAlpha(item.bgColor),
                                            color: 'black',
                                            ...(item.isPending ? PENDING_LEAVE_STYLE : {})
                                        }}
                                        title={item.fullName + (item.isActual ? '（実績・編集不可）' : '')}
                                    >
                                        {item.displayName}
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="h-6"></div>
                        )}
                    </td>
                );
            })}
        </tr>
    );
};

export default React.memo(WorkerRow);
