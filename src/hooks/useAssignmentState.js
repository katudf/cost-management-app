import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { fetchAllPages } from '../lib/fetchAllPages';
import { mergeFetchedAssignments, sameAssignmentSlot, isTempAssignment } from '../utils/assignmentMerge';
import { supabase } from '../lib/supabase';
import { toDateStr, addDays, getMonday, buildDateColumns } from '../utils/dateUtils';
import { DEFAULT_COLORS, PROJECT_STATUS } from '../utils/constants';
import { buildAssignmentLookup, projectColor, isBarProject } from '../utils/scheduleDisplay';
import { fetchCompanyHolidays, deleteCompanyHoliday, upsertCompanyHoliday } from './useCompanyHolidays';
import { isActualHoliday, HOLIDAY_DESCRIPTION } from '../utils/holidayUtils';
import { errorReason } from '../utils/errorMessage';

// 配置レコード配列から workerId_date → 配置配列（assignment_order順）のルックアップを作る純関数。
// 共有表示・作業員画面と同じ規則にするため utils/scheduleDisplay.js に置き、ここから再公開する。
export { buildAssignmentLookup };

// targetWorkerIds × targetDates の範囲でassignmentLookupから既存配置を集め、
// dayOffset/workerOffsetを付与したコピー用データと、元の配置レコード一覧を返す純関数。
// handleActionCopy/handleActionCutの双方が同じ構築ロジックに依存する（§9.19）。
export function buildCopiedAssignments(targetWorkerIds, targetDates, assignmentLookup) {
    const baseDate = new Date(targetDates[0]);
    const copiedData = [];
    const sourceRecords = [];

    targetWorkerIds.forEach((workerId, workerOffset) => {
        targetDates.forEach(dateStr => {
            const existing = assignmentLookup[`${workerId}_${dateStr}`] || [];
            const currentDate = new Date(dateStr);
            const dayOffset = Math.round((currentDate - baseDate) / (1000 * 60 * 60 * 24));

            existing.forEach(a => {
                copiedData.push({
                    dayOffset,
                    workerOffset,
                    projectId: a.projectId,
                    title: a.title,
                    assignment_order: a.assignment_order,
                    planned_count: a.planned_count ?? null
                });
                sourceRecords.push(a);
            });
        });
    });

    return { copiedData, sourceRecords };
}

export function useAssignmentState({
    projects,
    workers,
    customers,
    setProjects,
    showToast,
    setActiveProjectId,
    setActiveTab,
    allProjectsSummary
}) {
    const [staticLoading, setStaticLoading] = useState(true);
    const [periodLoading, setPeriodLoading] = useState(true);
    const [assignments, setAssignments] = useState([]);
    const [taskRecords, setTaskRecords] = useState([]);
    const [barProjects, setBarProjects] = useState([]);
    const [companyHolidays, setCompanyHolidays] = useState([]);
    const [projectSuspensions, setProjectSuspensions] = useState([]);

    // 会社休日のセル編集ポップアップ
    const [editHolidayCell, setEditHolidayCell] = useState(null);
    // プロジェクトカラー編集ポップアップ
    const [editColorPopup, setEditColorPopup] = useState(null);
    // セル編集ポップアップ
    const [editCell, setEditCell] = useState(null);

    // ドラッグ選択
    const [isDragging, setIsDragging] = useState(false);
    const [dragWorkerId, setDragWorkerId] = useState(null); // ドラッグ開始位置の作業員（起点）
    const [dragWorkerIds, setDragWorkerIds] = useState([]); // 列方向（縦）選択中の作業員ID配列
    const [dragCells, setDragCells] = useState([]); // 選択中のdateStr配列
    const [dragSourceCell, setDragSourceCell] = useState(null); // ドラッグ開始セル
    const [dragDirection, setDragDirection] = useState(null); // 'row' | 'col' | null（未確定）
    const dragStartRef = useRef(null); // { workerId, dateStr } ドラッグ開始セル情報

    // ツールチップ表示用
    const [hoverProjectStats, setHoverProjectStats] = useState(null);
    // クリップボード (コピペ用)
    const [clipboard, setClipboard] = useState(null);
    const [draggingGantt, setDraggingGantt] = useState(null);

    // Undo履歴（配置の追加・削除・並替え操作の逆操作スタック）
    const [undoStack, setUndoStack] = useState([]);
    const undoingRef = useRef(false);

    const popupRef = useRef(null);
    // 取得系の useCallback の依存に入れずに最新の showToast を使うための ref
    const showToastRef = useRef(showToast);
    showToastRef.current = showToast;
    // 期間データの取得の世代（古い応答を捨てる）
    const periodFetchSeqRef = useRef(0);
    // 期間データの取得中に届いた Realtime の変更（取得していないときは null）
    const periodEventsRef = useRef(null);
    const tableContainerRef = useRef(null);

    // 表示期間
    const [startDate, setStartDate] = useState(() => getMonday(new Date()));
    const totalDays = 56;

    const isLoading = staticLoading || periodLoading;

    // 退社済み・配置表非表示の作業員を除外
    const activeWorkers = useMemo(() => {
        return (workers || []).filter(w => !w.resignation_date && w.show_in_assignment !== false);
    }, [workers]);

    // 顧客情報のMap
    const customerMap = useMemo(() => {
        const map = {};
        (customers || []).forEach(c => {
            map[c.id] = c.name;
        });
        return map;
    }, [customers]);

    // 今日の日付文字列
    const todayStr = useMemo(() => toDateStr(new Date()), []);

    // 会社休日の日付 → レコードのMap（セル描画時のO(N)走査を排除）
    const holidayMap = useMemo(() => {
        const map = {};
        companyHolidays.forEach(h => { map[h.date] = h; });
        return map;
    }, [companyHolidays]);

    // 休工期間の project_id → レコード配列のMap
    const suspensionsByProject = useMemo(() => {
        const map = {};
        projectSuspensions.forEach(s => {
            if (!map[s.project_id]) map[s.project_id] = [];
            map[s.project_id].push(s);
        });
        return map;
    }, [projectSuspensions]);

    // ===== 日付・稼働日数ロジック (休日考慮) =====
    const isHoliday = useCallback((dateObj) => {
        const dow = dateObj.getDay();
        if (dow === 0) return true; // 日曜は常に休み
        const h = holidayMap[toDateStr(dateObj)];
        return isActualHoliday(h);
    }, [holidayMap]);

    const countWorkingDays = useCallback((startStr, endStr) => {
        let count = 0;
        const start = new Date(startStr + 'T00:00:00');
        const end = new Date(endStr + 'T00:00:00');
        if (start > end) return 0;

        let p = new Date(start);
        while (p <= end) {
            if (!isHoliday(p)) count++;
            p.setDate(p.getDate() + 1);
        }
        return count;
    }, [isHoliday]);

    const addWorkingDays = useCallback((startStr, daysToAdd) => {
        let p = new Date(startStr + 'T00:00:00');
        let remaining = daysToAdd;
        while (remaining > 0) {
            p.setDate(p.getDate() + 1);
            if (!isHoliday(p)) remaining--;
        }
        return toDateStr(p);
    }, [isHoliday]);

    // 日付配列
    const dateColumns = useMemo(() => buildDateColumns(startDate, totalDays), [startDate, totalDays]);


    // ===== データ取得 =====
    // 期間に依存しないマスタ系データ（案件バー・会社休日・休工期間）
    const fetchStaticData = useCallback(async () => {
        setStaticLoading(true);
        try {
            const [pRes, hData] = await Promise.all([
                supabase
                    .from('Projects')
                    .select('id, name, startDate, endDate, bar_color, status, display_order, customerId, is_prime_contractor')
                    .in('status', [PROJECT_STATUS.SCHEDULED, PROJECT_STATUS.IN_PROGRESS])
                    .order('display_order', { ascending: true, nullsFirst: false })
                    .order('created_at', { ascending: true }),
                fetchCompanyHolidays()
            ]);

            if (pRes.error) throw pRes.error;
            const pData = pRes.data || [];
            // DB 側で予定・施工中に絞り、表示順 → 作成日時で並べているので、有給用を除いた順番がバーの並び位置になる
            // （色の規則は共有表示・作業員画面と共通: utils/scheduleDisplay.js）
            setBarProjects(pData
                .filter(isBarProject)
                .map((p, idx) => ({
                    ...p,
                    color: projectColor(p, idx)
                }))
            );
            setCompanyHolidays(hData);

            const projectIds = pData.map(p => p.id);
            if (projectIds.length > 0) {
                const { data: sData, error: sError } = await supabase
                    .from('ProjectSuspensions')
                    .select('*')
                    .in('project_id', projectIds);
                if (sError) throw sError;
                setProjectSuspensions(sData || []);
            } else {
                setProjectSuspensions([]);
            }
        } catch (e) {
            console.error('配置表マスタデータ取得エラー:', e);
            showToastRef.current?.('配置表の現場・休工の読み込みに失敗しました。再読み込みしてください。（' + errorReason(e) + '）', 'error');
        } finally {
            setStaticLoading(false);
        }
    }, []);

    // 表示期間に依存するデータ（配置・日報実績）
    const fetchPeriodData = useCallback(async () => {
        // 期間を素早く切り替えたとき、古い期間の応答で新しい表示を上書きしないよう、最新の要求だけを反映する
        const seq = ++periodFetchSeqRef.current;
        // 取得のクエリより後に確定した変更を当て直すため、取得中に届いた Realtime の変更を記録する
        periodEventsRef.current = [];
        setPeriodLoading(true);
        try {
            const startStr = toDateStr(startDate);
            const endStr = toDateStr(addDays(startDate, totalDays - 1));

            // 56 日分は 1000 行（PostgREST の上限）を超えうるので、ページを分けて全件取る。並び順は一意にする
            const assignmentsQuery = fetchAllPages(() => supabase
                .from('Assignments')
                .select('*')
                .gte('date', startStr)
                .lte('date', endStr)
                .order('date', { ascending: true })
                .order('id', { ascending: true }));

            // 過去(今日含む)日付の日報実績を取得
            const pastEndStr = todayStr <= endStr ? todayStr : endStr;
            const taskRecordsQuery = todayStr >= startStr
                ? fetchAllPages(() => supabase
                    .from('TaskRecords')
                    .select('id, project_id, worker_name, date')
                    .gte('date', startStr)
                    .lte('date', pastEndStr)
                    .order('date', { ascending: true })
                    .order('id', { ascending: true }))
                : Promise.resolve({ data: [], error: null });

            const [aRes, trRes] = await Promise.all([assignmentsQuery, taskRecordsQuery]);
            if (seq !== periodFetchSeqRef.current) return;
            // 取得に失敗したときは空で上書きしない（空いて見えるマスに二重に配置してしまうため）
            if (aRes.error) throw aRes.error;
            if (trRes.error) throw trRes.error;
            const fetched = aRes.data || [];
            const events = periodEventsRef.current;
            periodEventsRef.current = null;
            // 取得中に届いた変更を当て直し、まだ確定していない配置（temp-）も残す（utils/assignmentMerge.js）
            setAssignments(prev => mergeFetchedAssignments(fetched, prev, events));
            setTaskRecords(trRes.data || []);
        } catch (e) {
            if (seq !== periodFetchSeqRef.current) return;
            periodEventsRef.current = null;
            console.error('配置表データ取得エラー:', e);
            showToastRef.current?.('配置表の読み込みに失敗しました。表示が古いか欠けている可能性があります。再読み込みしてください。（' + errorReason(e) + '）', 'error');
        } finally {
            // 新しい要求がまだ読み込み中なら、古い要求の終了で「読み込み中」を消さない
            if (seq === periodFetchSeqRef.current) setPeriodLoading(false);
        }
    }, [startDate, todayStr]);

    // 全データの再取得（外部から呼ぶ用）
    const fetchAssignments = useCallback(async () => {
        await Promise.all([fetchStaticData(), fetchPeriodData()]);
    }, [fetchStaticData, fetchPeriodData]);

    useEffect(() => {
        fetchStaticData();
    }, [fetchStaticData]);

    useEffect(() => {
        fetchPeriodData();
    }, [fetchPeriodData]);

    // リアルタイム購読（マウント時に1回だけ）
    useEffect(() => {
        const channel = supabase
            .channel('assignments_realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'Assignments' }, (payload) => {
                // 期間の取得中なら、取得結果に当て直すために記録しておく
                if (periodEventsRef.current) periodEventsRef.current.push(payload);
                setAssignments(prev => {
                    if (payload.eventType === 'INSERT') {
                        if (prev.some(a => a.id === payload.new.id)) return prev;

                        // 楽観的更新の中の未確定データ（temp-）と一致するか確認
                        const pendingOptimistic = prev.some(a => isTempAssignment(a) && sameAssignmentSlot(a, payload.new));
                        if (pendingOptimistic) return prev;

                        return [...prev, payload.new];
                    }
                    if (payload.eventType === 'UPDATE') {
                        return prev.map(a => a.id === payload.new.id ? payload.new : a);
                    }
                    if (payload.eventType === 'DELETE') {
                        return prev.filter(a => a.id !== payload.old.id);
                    }
                    return prev;
                });
            })
            .subscribe();

        return () => {
            supabase.removeChannel(channel);
        };
    }, []);

    // ポップアップ外クリックで閉じる
    useEffect(() => {
        const handleClickOutside = (e) => {
            if (popupRef.current && !popupRef.current.contains(e.target)) {
                setEditCell(null);
            }
            if (editColorPopup && !e.target.closest('.color-popup')) {
                setEditColorPopup(null);
            }
        };
        if (editCell) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [editCell, editColorPopup]);

    // ドラッグ中のmouseup（window全体）
    useEffect(() => {
        const handleMouseUp = () => {
            if (isDragging && dragWorkerId && dragSourceCell) {
                if (dragDirection === 'col' && dragWorkerIds.length > 0) {
                    // 列方向（縦）選択 → 複数作業員・単一日付
                    const dateStr = dragCells[0];
                    setEditCell({
                        workerId: dragWorkerIds[0],
                        workerIds: [...dragWorkerIds],
                        dateStr,
                        dragDates: null,
                        top: dragSourceCell.top,
                        left: dragSourceCell.left,
                        showAbove: dragSourceCell.showAbove
                    });
                } else if (dragCells.length > 0) {
                    // 行方向（横）選択 → 単一作業員・複数日付
                    const firstDateStr = dragCells[0];
                    setEditCell({
                        workerId: dragWorkerId,
                        workerIds: [dragWorkerId],
                        dateStr: firstDateStr,
                        dragDates: [...dragCells],
                        top: dragSourceCell.top,
                        left: dragSourceCell.left,
                        showAbove: dragSourceCell.showAbove
                    });
                }
            }
            setIsDragging(false);
            setDragDirection(null);
            dragStartRef.current = null;
        };

        if (isDragging) {
            window.addEventListener('mouseup', handleMouseUp);
        }
        return () => window.removeEventListener('mouseup', handleMouseUp);
    }, [isDragging, dragCells, dragWorkerId, dragWorkerIds, dragDirection, dragSourceCell]);

    // === ガントチャート (案件バー) ドラッグ & リサイズ ===
    const handleGanttPointerDown = useCallback((e, proj, mode) => {
        e.preventDefault();
        e.stopPropagation();
        const origWorkingDays = countWorkingDays(proj.startDate, proj.endDate);
        setDraggingGantt({
            projectId: proj.id,
            mode,
            initialStartStr: proj.startDate,
            initialEndStr: proj.endDate,
            origWorkingDays,
            startX: e.clientX,
            tempStartStr: proj.startDate,
            tempEndStr: proj.endDate
        });
    }, [countWorkingDays]);

    useEffect(() => {
        if (!draggingGantt) return;

        const handlePointerMove = (e) => {
            e.preventDefault();
            const dx = e.clientX - draggingGantt.startX;
            const diffDays = Math.round(dx / 48); // 1セル=48px

            let newStartStr = draggingGantt.initialStartStr;
            let newEndStr = draggingGantt.initialEndStr;

            if (draggingGantt.mode === 'move') {
                newStartStr = toDateStr(addDays(new Date(draggingGantt.initialStartStr), diffDays));
                newEndStr = addWorkingDays(newStartStr, Math.max(0, draggingGantt.origWorkingDays - 1));
            } else if (draggingGantt.mode === 'start') {
                newStartStr = toDateStr(addDays(new Date(draggingGantt.initialStartStr), diffDays));
                if (newStartStr > newEndStr) newStartStr = newEndStr;
            } else if (draggingGantt.mode === 'end') {
                newEndStr = toDateStr(addDays(new Date(draggingGantt.initialEndStr), diffDays));
                if (newEndStr < newStartStr) newEndStr = newStartStr;
            }

            setDraggingGantt(prev => ({
                ...prev,
                tempStartStr: newStartStr,
                tempEndStr: newEndStr
            }));
        };

        const handlePointerUp = async (e) => {
            e.preventDefault();
            const { projectId, tempStartStr, tempEndStr, initialStartStr, initialEndStr } = draggingGantt;
            setDraggingGantt(null);

            if (tempStartStr !== initialStartStr || tempEndStr !== initialEndStr) {
                // Optimistic Update
                setBarProjects(prev => prev.map(p =>
                    p.id === projectId ? { ...p, startDate: tempStartStr, endDate: tempEndStr } : p
                ));

                // Global Status Sync
                if (setProjects) {
                    setProjects(prev => prev.map(p =>
                        p.id === projectId ? { ...p, startDate: tempStartStr, endDate: tempEndStr } : p
                    ));
                }

                try {
                    const { error } = await supabase.from('Projects').update({ startDate: tempStartStr, endDate: tempEndStr }).eq('id', projectId);
                    if (error) throw error;
                    showToast('工期を更新しました', 'success');
                } catch (error) {
                    console.error('工期更新エラー:', error);
                    showToast('工期の更新に失敗しました', 'error');
                }
            } else {
                setEditColorPopup({
                    projectId: projectId,
                    top: e.clientY,
                    left: e.clientX
                });
            }
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', handlePointerUp);
        return () => {
            window.removeEventListener('pointermove', handlePointerMove);
            window.removeEventListener('pointerup', handlePointerUp);
        };
    }, [draggingGantt, addWorkingDays, showToast, setProjects]);

    // prj map
    const projectMap = useMemo(() => {
        const barColorById = {};
        barProjects.forEach(bp => { barColorById[bp.id] = bp.color; });
        const map = {};
        projects.forEach((p) => {
            // 作業員行には工事短縮名を優先表示（未入力時は管理現場名）
            // バーに出ない案件（完了など）は個別色か灰色（共有表示・作業員画面と同じ規則）
            map[p.id] = {
                name: p.short_name?.trim() || p.siteName || '無題',
                color: barColorById[p.id] || projectColor(p, undefined)
            };
        });
        return map;
    }, [projects, barProjects]);

    const allProjects = useMemo(() => {
        const excludedNames = ["【会社】有給", "有給", "【有給】"];
        return projects
            .filter(p => (p.status === PROJECT_STATUS.SCHEDULED || p.status === PROJECT_STATUS.IN_PROGRESS) && !excludedNames.includes(p.siteName))
            .map((p, idx) => ({
                id: p.id,
                name: p.siteName || '無題',
                color: projectMap[p.id]?.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length]
            }));
    }, [projects, projectMap]);

    const assignmentLookup = useMemo(() => buildAssignmentLookup(assignments), [assignments]);

    // 任意期間の配置ルックアップを取得（Excel出力用。表示中のstateは変更しない）
    const fetchAssignmentLookupForRange = useCallback(async (startStr, endStr) => {
        // 出力する期間が長いと 1000 行を超えるので、ページを分けて全件取る
        const { data, error } = await fetchAllPages(() => supabase
            .from('Assignments')
            .select('*')
            .gte('date', startStr)
            .lte('date', endStr)
            .order('date', { ascending: true })
            .order('id', { ascending: true }));
        if (error) throw error;
        return buildAssignmentLookup(data || []);
    }, []);

    // 日報実績ルックアップ（worker.id + date → 現場IDの配列）
    const taskRecordLookup = useMemo(() => {
        const workerNameToId = {};
        (workers || []).forEach(w => { workerNameToId[w.name] = w.id; });
        const lookup = {};
        taskRecords.forEach(tr => {
            const wId = workerNameToId[tr.worker_name];
            if (!wId) return;
            const key = `${wId}_${tr.date}`;
            if (!lookup[key]) lookup[key] = new Set();
            lookup[key].add(tr.project_id);
        });
        const result = {};
        Object.keys(lookup).forEach(key => {
            result[key] = Array.from(lookup[key]);
        });
        return result;
    }, [taskRecords, workers]);

    // === Undo（元に戻す）機能 ===
    // entry: { label, undo: async () => Promise<void> }
    const pushUndo = useCallback((entry) => {
        if (undoingRef.current) return;
        setUndoStack(prev => [...prev.slice(-19), entry]); // 直近20件まで保持
    }, []);

    // 削除されたAssignmentsレコードをDBに再INSERTし、stateにも反映する（Undo用）
    const restoreAssignments = useCallback(async (records) => {
        if (!records || records.length === 0) return;
        const inserts = records.map(r => ({
            workerId: r.workerId,
            projectId: r.projectId,
            date: r.date,
            title: r.title,
            assignment_order: r.assignment_order,
            planned_count: r.planned_count ?? null
        }));
        const { data, error } = await supabase.from('Assignments').insert(inserts).select();
        if (error) throw error;
        if (data) {
            setAssignments(prev => [...prev, ...data]);
        }
    }, []);

    // 追加されたAssignmentsレコードをID指定でDBから削除し、stateにも反映する（Undo用）
    const deleteAssignmentsByIds = useCallback(async (ids) => {
        if (!ids || ids.length === 0) return;
        setAssignments(prev => prev.filter(a => !ids.includes(a.id)));
        const { error } = await supabase.from('Assignments').delete().in('id', ids);
        if (error) throw error;
    }, []);

    const undo = useCallback(async () => {
        if (undoStack.length === 0) return;
        const entry = undoStack[undoStack.length - 1];
        setUndoStack(prev => prev.slice(0, -1));
        undoingRef.current = true;
        try {
            await entry.undo();
            showToast(`「${entry.label}」を元に戻しました`, 'success');
        } catch (err) {
            console.error('Undo実行エラー:', err);
            showToast('元に戻す操作に失敗しました', 'error');
        } finally {
            undoingRef.current = false;
        }
    }, [undoStack, showToast]);

    // === キーボードとUIからのアクションハンドラ ===
    const handleActionDelete = useCallback(async () => {
        if (!editCell) return;
        const targetDates = editCell.dragDates || [editCell.dateStr];
        const targetWorkerIds = editCell.workerIds && editCell.workerIds.length > 0 ? editCell.workerIds : [editCell.workerId];
        const toDelete = [];
        targetWorkerIds.forEach(workerId => {
            targetDates.forEach(dateStr => {
                const existing = assignmentLookup[`${workerId}_${dateStr}`] || [];
                toDelete.push(...existing);
            });
        });
        if (toDelete.length === 0) return;

        const idsToDelete = toDelete.map(a => a.id);
        const deletedRecords = toDelete.map(a => ({ ...a }));
        setAssignments(prev => prev.filter(a => !idsToDelete.includes(a.id)));
        try {
            const { error } = await supabase.from('Assignments').delete().in('id', idsToDelete);
            if (error) throw error;
            showToast(`${toDelete.length}件の配置を削除しました`, 'success');
            pushUndo({
                label: '配置の削除',
                undo: () => restoreAssignments(deletedRecords)
            });
        } catch (err) {
            console.error('一括削除エラー', err);
            // DBには残っているので画面も元に戻す
            setAssignments(prev => [...prev, ...deletedRecords]);
            showToast('削除に失敗しました', 'error');
        }
        setEditCell(null);
        setDragCells([]);
    }, [editCell, assignmentLookup, showToast, pushUndo, restoreAssignments]);

    const handleActionCopy = useCallback(() => {
        if (!editCell) return;
        const targetDates = editCell.dragDates || [editCell.dateStr];
        const targetWorkerIds = editCell.workerIds && editCell.workerIds.length > 0 ? editCell.workerIds : [editCell.workerId];
        const { copiedData } = buildCopiedAssignments(targetWorkerIds, targetDates, assignmentLookup);

        if (copiedData.length > 0) {
            setClipboard({ type: 'copy', data: copiedData });
            showToast(`選択範囲（${copiedData.length}件）をコピーしました`, 'success');
            setEditCell(null);
            setDragCells([]);
        }
    }, [editCell, assignmentLookup, showToast]);

    const handleActionCut = useCallback(async () => {
        if (!editCell) return;
        const targetDates = editCell.dragDates || [editCell.dateStr];
        const targetWorkerIds = editCell.workerIds && editCell.workerIds.length > 0 ? editCell.workerIds : [editCell.workerId];
        const { copiedData, sourceRecords: toDelete } = buildCopiedAssignments(targetWorkerIds, targetDates, assignmentLookup);

        if (copiedData.length > 0) {
            setClipboard({ type: 'cut', data: copiedData });
            setEditCell(null);
            setDragCells([]);

            const idsToDelete = toDelete.map(a => a.id);
            const deletedRecords = toDelete.map(a => ({ ...a }));
            setAssignments(prev => prev.filter(a => !idsToDelete.includes(a.id)));
            try {
                const { error } = await supabase.from('Assignments').delete().in('id', idsToDelete);
                if (error) throw error;
                showToast(`${copiedData.length}件をカットしました`, 'success');
                pushUndo({
                    label: '配置のカット',
                    undo: () => restoreAssignments(deletedRecords)
                });
            } catch (err) {
                console.error('カットエラー', err);
                // 元の配置はDBに残っているため、画面を戻し、貼り付けで重複しないようクリップボードも空にする
                setAssignments(prev => [...prev, ...deletedRecords]);
                setClipboard(null);
                showToast('カットに失敗しました', 'error');
            }
        }
    }, [editCell, assignmentLookup, showToast, pushUndo, restoreAssignments]);

    const handleActionPaste = useCallback(async () => {
        if (!editCell || !clipboard || !clipboard.data || clipboard.data.length === 0) return;

        const targetDates = editCell.dragDates || [editCell.dateStr];
        const targetWorkerIds = editCell.workerIds && editCell.workerIds.length > 0 ? editCell.workerIds : [editCell.workerId];
        const baseDateStr = targetDates[0];
        const baseDate = new Date(baseDateStr);

        const newRecords = [];
        const tempIds = [];

        const isSingleDayCopy = clipboard.data.every(item => item.dayOffset === 0);
        const isMultiDayPasteTarget = targetDates.length > 1;
        const isSingleWorkerCopy = clipboard.data.every(item => (item.workerOffset || 0) === 0);
        const isMultiWorkerPasteTarget = targetWorkerIds.length > 1;

        const pushRecord = (workerId, dateStr, item) => {
            const tempId = `temp-${Date.now()}-${Math.random()}`;
            tempIds.push(tempId);
            newRecords.push({
                id: tempId,
                workerId,
                projectId: item.projectId,
                date: dateStr,
                title: item.title,
                assignment_order: item.assignment_order,
                planned_count: item.planned_count ?? null
            });
        };

        if (isSingleWorkerCopy && isMultiWorkerPasteTarget) {
            // 列方向（縦）貼り付け：単一日付・複数作業員へ展開
            const dateStr = targetDates[0];
            targetWorkerIds.forEach(wId => {
                clipboard.data.forEach(item => pushRecord(wId, dateStr, item));
            });
        } else if (isSingleDayCopy && isMultiDayPasteTarget) {
            const workerId = targetWorkerIds[0];
            targetDates.forEach(tDateStr => {
                clipboard.data.forEach(item => pushRecord(workerId, tDateStr, item));
            });
        } else {
            const workerId = targetWorkerIds[0];
            clipboard.data.forEach(item => {
                const targetDate = new Date(baseDate);
                targetDate.setDate(targetDate.getDate() + item.dayOffset);
                const targetDateStr = targetDate.toISOString().split('T')[0];
                pushRecord(workerId, targetDateStr, item);
            });
        }

        setAssignments(prev => [...prev, ...newRecords]);
        try {
            const inserts = newRecords.map(r => ({
                workerId: r.workerId,
                projectId: r.projectId,
                date: r.date,
                title: r.title,
                assignment_order: r.assignment_order,
                planned_count: r.planned_count ?? null
            }));

            const { data, error } = await supabase.from('Assignments').insert(inserts).select();
            if (error) throw error;
            if (data) {
                setAssignments(prev => {
                    let updated = [...prev];
                    data.forEach((d, i) => {
                        if (tempIds[i]) {
                            updated = updated.map(a => a.id === tempIds[i] ? d : a);
                        }
                    });
                    return updated;
                });
                const insertedIds = data.map(d => d.id);
                pushUndo({
                    label: '配置の貼り付け',
                    undo: () => deleteAssignmentsByIds(insertedIds)
                });
            }
            showToast(`${newRecords.length}件の配置を展開しました`, 'success');
            setEditCell(null);
            setDragCells([]);
        } catch (err) {
            console.error('ペーストエラー', err);
            setAssignments(prev => prev.filter(a => !tempIds.includes(a.id)));
            showToast('ペーストに失敗しました', 'error');
        }
    }, [editCell, clipboard, showToast, pushUndo, deleteAssignmentsByIds]);

    // キーボードショートカット（セル編集ポップアップ表示中のみ有効）
    useEffect(() => {
        if (!editCell) return;

        const handleKeyDown = (e) => {
            const tag = e.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;

            if (e.key === 'Escape') {
                setEditCell(null);
                return;
            }
            if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                handleActionDelete();
                return;
            }
            if (e.ctrlKey || e.metaKey) {
                const key = e.key.toLowerCase();
                if (key === 'c') {
                    e.preventDefault();
                    handleActionCopy();
                } else if (key === 'x') {
                    e.preventDefault();
                    handleActionCut();
                } else if (key === 'v') {
                    e.preventDefault();
                    handleActionPaste();
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [editCell, handleActionDelete, handleActionCopy, handleActionCut, handleActionPaste]);

    // Ctrl+Z / Cmd+Z（セル編集ポップアップの表示有無に関わらずグローバルに有効）
    useEffect(() => {
        const handleUndoKeyDown = (e) => {
            const tag = e.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;

            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                undo();
            }
        };

        window.addEventListener('keydown', handleUndoKeyDown);
        return () => window.removeEventListener('keydown', handleUndoKeyDown);
    }, [undo]);

    // === 配置編集アクション ===

    // 戻り値: 入れた件数（同じものが既にある・失敗したときは 0）
    const addAssignment = useCallback(async (workerId, dateStr, projectId, title = null) => {
        const existingForCell = assignmentLookup[`${workerId}_${dateStr}`] || [];
        if (projectId && existingForCell.some(a => a.projectId === projectId)) return 0;
        if (title && existingForCell.some(a => a.title === title)) return 0;

        const tempId = `temp-${Date.now()}-${Math.random()}`;
        const optimisticRecord = {
            id: tempId,
            workerId,
            projectId: projectId || null,
            date: dateStr,
            title: title || null,
            assignment_order: existingForCell.length + 1
        };
        setAssignments(prev => [...prev, optimisticRecord]);

        try {
            const { data, error } = await supabase
                .from('Assignments')
                .insert([{
                    workerId,
                    projectId: projectId || null,
                    date: dateStr,
                    title: title || null,
                    assignment_order: existingForCell.length + 1
                }])
                .select();

            if (error) throw error;
            if (data && data[0]) {
                setAssignments(prev => prev.map(a => a.id === tempId ? data[0] : a));
                pushUndo({
                    label: '配置の追加',
                    undo: () => deleteAssignmentsByIds([data[0].id])
                });
            }
            return 1;
        } catch (e) {
            console.error('配置追加エラー:', e);
            setAssignments(prev => prev.filter(a => a.id !== tempId));
            showToast(e?.code === '42501'
                ? '配置表の編集権限がありません（管理者・事務のみ編集可）'
                : '配置の追加に失敗しました。', 'error');
            return 0;
        }
    }, [assignmentLookup, showToast, pushUndo, deleteAssignmentsByIds]);

    const addAssignmentBatch = useCallback(async (workerId, dateStrs, projectId, title = null) => {
        const newRecords = [];
        const tempIds = [];

        for (const dateStr of dateStrs) {
            const existingForCell = assignmentLookup[`${workerId}_${dateStr}`] || [];
            if (projectId && existingForCell.some(a => a.projectId === projectId)) continue;
            if (title && existingForCell.some(a => a.title === title)) continue;

            const tempId = `temp-${Date.now()}-${Math.random()}`;
            tempIds.push(tempId);
            newRecords.push({
                id: tempId,
                workerId,
                projectId: projectId || null,
                date: dateStr,
                title: title || null,
                assignment_order: existingForCell.length + 1
            });
        }

        if (newRecords.length === 0) return 0;

        setAssignments(prev => [...prev, ...newRecords]);

        try {
            const inserts = newRecords.map(r => ({
                workerId: r.workerId,
                projectId: r.projectId,
                date: r.date,
                title: r.title,
                assignment_order: r.assignment_order
            }));

            const { data, error } = await supabase
                .from('Assignments')
                .insert(inserts)
                .select();

            if (error) throw error;
            if (data) {
                setAssignments(prev => {
                    let updated = [...prev];
                    data.forEach((d, i) => {
                        if (tempIds[i]) {
                            updated = updated.map(a => a.id === tempIds[i] ? d : a);
                        }
                    });
                    return updated;
                });
                const insertedIds = data.map(d => d.id);
                pushUndo({
                    label: '配置の一括追加',
                    undo: () => deleteAssignmentsByIds(insertedIds)
                });
            }
            return newRecords.length;
        } catch (e) {
            console.error('一括配置追加エラー:', e);
            setAssignments(prev => prev.filter(a => !tempIds.includes(a.id)));
            showToast(e?.code === '42501'
                ? '配置表の編集権限がありません（管理者・事務のみ編集可）'
                : '配置の追加に失敗しました。', 'error');
            return 0;
        }
    }, [assignmentLookup, showToast, pushUndo, deleteAssignmentsByIds]);

    // 下請け会社の予定人数（Assignments.planned_count）。空にすると NULL（人数なし）
    const updatePlannedCount = useCallback(async (assignmentId, count) => {
        const next = count === '' || count === null || count === undefined ? null : Number(count);
        if (next !== null && !(next >= 0)) {
            showToast('人数は0以上で入力してください。', 'error');
            return;
        }
        let previous;
        setAssignments(prev => prev.map(a => {
            if (a.id !== assignmentId) return a;
            previous = a.planned_count ?? null;
            return { ...a, planned_count: next };
        }));
        const { error } = await supabase.from('Assignments').update({ planned_count: next }).eq('id', assignmentId);
        if (error) {
            console.error('予定人数の保存エラー:', error);
            setAssignments(prev => prev.map(a => (a.id === assignmentId ? { ...a, planned_count: previous ?? null } : a)));
            showToast('予定人数の保存に失敗しました。', 'error');
            return;
        }
        pushUndo({
            label: '予定人数の変更',
            undo: async () => {
                const { error: undoError } = await supabase.from('Assignments').update({ planned_count: previous ?? null }).eq('id', assignmentId);
                if (undoError) throw undoError;
                setAssignments(prev => prev.map(a => (a.id === assignmentId ? { ...a, planned_count: previous ?? null } : a)));
            }
        });
    }, [showToast, pushUndo]);

    const removeAssignment = useCallback(async (assignmentId) => {
        let removed = null;
        setAssignments(prev => {
            removed = prev.find(a => a.id === assignmentId) || null;
            return prev.filter(a => a.id !== assignmentId);
        });

        try {
            const { error } = await supabase
                .from('Assignments')
                .delete()
                .eq('id', assignmentId);

            if (error) throw error;
            if (removed) {
                const removedRecord = { ...removed };
                pushUndo({
                    label: '配置の削除',
                    undo: () => restoreAssignments([removedRecord])
                });
            }
        } catch (e) {
            console.error('配置削除エラー:', e);
            if (removed) setAssignments(prev => [...prev, removed]);
            showToast('配置の削除に失敗しました。', 'error');
        }
    }, [showToast, pushUndo, restoreAssignments]);

    const handleAssignmentReorder = useCallback(async (draggedId, targetId) => {
        if (!editCell) return;
        if (draggedId === targetId) return;

        const editCellAssignments = assignmentLookup[`${editCell.workerId}_${editCell.dateStr}`] || [];
        const items = [...editCellAssignments];
        const dragIdx = items.findIndex(a => a.id === draggedId);
        const targetIdx = items.findIndex(a => a.id === targetId);

        if (dragIdx === -1 || targetIdx === -1) return;

        const nextItems = [...items];
        const [draggedItem] = nextItems.splice(dragIdx, 1);
        nextItems.splice(targetIdx, 0, draggedItem);

        const updatedItems = nextItems.map((item, i) => ({ ...item, assignment_order: i + 1 }));

        setAssignments(prev => {
            const next = [...prev];
            updatedItems.forEach(updated => {
                const idx = next.findIndex(a => a.id === updated.id);
                if (idx !== -1) next[idx] = updated;
            });
            return next;
        });

        try {
            const promises = updatedItems.map(item =>
                supabase.from('Assignments').update({ assignment_order: item.assignment_order }).eq('id', item.id)
            );
            const results = await Promise.all(promises);
            const failed = results.find(r => r.error);
            if (failed) throw failed.error;
        } catch (e) {
            console.error('順番変更エラー:', e);
            // 画面の並びをDB側（変更前）に戻す
            setAssignments(prev => {
                const next = [...prev];
                items.forEach(original => {
                    const idx = next.findIndex(a => a.id === original.id);
                    if (idx !== -1) next[idx] = original;
                });
                return next;
            });
            showToast('順番の変更に失敗しました。', 'error');
        }
    }, [editCell, assignmentLookup, showToast]);

    const handleProjectReorder = useCallback(async (draggedId, targetId) => {
        if (draggedId === targetId) return;

        // 並べ替え前の一覧を控えておき、保存に失敗したら画面を元に戻す。
        // （以前は setState の更新関数の中で保存を始めていた。更新関数は StrictMode で2回呼ばれ得るため、
        //   保存が二重に走り、失敗しても画面は並べ替え後のままだった）
        const previous = barProjects;
        const dragIdx = previous.findIndex(p => p.id === draggedId);
        const targetIdx = previous.findIndex(p => p.id === targetId);
        if (dragIdx === -1 || targetIdx === -1) return;

        const next = [...previous];
        const [draggedItem] = next.splice(dragIdx, 1);
        next.splice(targetIdx, 0, draggedItem);
        setBarProjects(next);

        try {
            const { data: maxData, error: maxError } = await supabase
                .from('Projects')
                .select('display_order')
                .not('display_order', 'is', null)
                .order('display_order', { ascending: false })
                .limit(1);
            if (maxError) throw maxError;

            const currentMax = maxData && maxData.length > 0 && maxData[0].display_order ? maxData[0].display_order : 0;
            const newProjectsData = next.map((p, idx) => ({ ...p, display_order: currentMax + idx + 1 }));

            const results = await Promise.all(newProjectsData.map(p =>
                supabase.from('Projects').update({ display_order: p.display_order }).eq('id', p.id)
            ));
            const failed = results.find(r => r.error);
            if (failed) throw failed.error;

            setBarProjects(current => current.map(p => {
                const found = newProjectsData.find(np => np.id === p.id);
                return found ? { ...p, display_order: found.display_order } : p;
            }));
        } catch (err) {
            console.error('案件並び順更新エラー:', err);
            // 一部だけ保存された可能性があるが、画面は並べ替え前に戻す（再読み込みで DB の状態に揃う）
            setBarProjects(previous);
            showToast('並び順の保存に失敗しました。', 'error');
        }
    }, [barProjects, showToast]);

    const updateProjectColor = useCallback(async (projectId, color) => {
        setBarProjects(prev => prev.map(p => p.id === projectId ? { ...p, color } : p));
        if (setProjects) {
            setProjects(prev => prev.map(p => p.id === projectId ? { ...p, bar_color: color } : p));
        }

        try {
            const { error } = await supabase.from('Projects').update({ bar_color: color }).eq('id', projectId);
            if (error) throw error;
            showToast('配置表カラーを更新しました', 'success');
        } catch (e) {
            console.error('カラー更新エラー:', e);
            showToast('カラーの更新に失敗しました', 'error');
        }
        setEditColorPopup(null);
    }, [setProjects, showToast]);

    const updateCompanyHoliday = useCallback(async (dateStr, description, existingId) => {
        try {
            if (description === null && existingId) {
                await deleteCompanyHoliday(existingId);
                setCompanyHolidays(prev => prev.filter(h => h.id !== existingId));
                showToast('予定を削除しました', 'success');
            } else if (description !== null) {
                // '休日' は「行事名なし＝単なる休日」の UI 表現なので、DB 上の null に戻す
                const saved = await upsertCompanyHoliday({
                    id: existingId,
                    date: dateStr,
                    description: description === HOLIDAY_DESCRIPTION ? null : description
                });
                if (saved) {
                    setCompanyHolidays(prev => existingId
                        ? prev.map(h => h.id === existingId ? saved : h)
                        : [...prev, saved]);
                }
                showToast('予定を保存しました', 'success');
            }
            setEditHolidayCell(null);
        } catch (err) {
            console.error('会社行事/休日 更新エラー:', err);
            showToast('保存に失敗しました', 'error');
        }
    }, [showToast]);

    // === ドラッグハンドラ ===

    const handleCellMouseDown = useCallback((e, workerId, dateStr) => {
        if (e.button !== 0) return;
        e.preventDefault();
        setEditCell(null);
        setEditHolidayCell(null);

        const cellRect = e.currentTarget.getBoundingClientRect();
        const containerRect = tableContainerRef.current?.getBoundingClientRect();
        const spaceBelow = window.innerHeight - cellRect.bottom;
        const showAbove = spaceBelow < 350;

        setIsDragging(true);
        setDragDirection(null);
        dragStartRef.current = { workerId, dateStr };
        setDragWorkerId(workerId);
        setDragWorkerIds([workerId]);
        setDragCells([dateStr]);
        setDragSourceCell({
            top: showAbove
                ? cellRect.top - (containerRect?.top || 0) + (tableContainerRef.current?.scrollTop || 0)
                : cellRect.bottom - (containerRect?.top || 0) + (tableContainerRef.current?.scrollTop || 0),
            left: cellRect.left - (containerRect?.left || 0) + (tableContainerRef.current?.scrollLeft || 0),
            showAbove
        });
    }, []);

    const handleCellMouseEnter = useCallback((workerId, dateStr) => {
        if (!isDragging || !dragStartRef.current) return;
        const { workerId: startWorkerId, dateStr: startDateStr } = dragStartRef.current;

        // 方向未確定の場合、移動先セルから行方向/列方向を判定する
        let direction = dragDirection;
        if (!direction) {
            if (workerId !== startWorkerId && dateStr === startDateStr) {
                direction = 'col';
                setDragDirection('col');
            } else if (dateStr !== startDateStr) {
                direction = 'row';
                setDragDirection('row');
            } else {
                return; // 起点セルのまま：方向未確定
            }
        }

        if (direction === 'row') {
            if (workerId !== startWorkerId) return;
            setDragCells(prev => {
                if (prev.length === 0) return [dateStr];
                if (prev[prev.length - 1] === dateStr) return prev;

                const startD = new Date(prev[0] + 'T00:00:00');
                const currentD = new Date(dateStr + 'T00:00:00');
                const step = startD <= currentD ? 1 : -1;

                const newCells = [];
                let tempD = new Date(startD);
                while (true) {
                    newCells.push(toDateStr(tempD));

                    if (tempD.getTime() === currentD.getTime()) break;
                    tempD.setDate(tempD.getDate() + step);
                }

                if (prev.length === newCells.length && prev.every((v, i) => v === newCells[i])) {
                    return prev;
                }
                return newCells;
            });
        } else {
            // 列方向（縦）：同一日付内で作業員範囲を拡張
            if (dateStr !== startDateStr) return;
            const startIdx = activeWorkers.findIndex(w => w.id === startWorkerId);
            const currentIdx = activeWorkers.findIndex(w => w.id === workerId);
            if (startIdx === -1 || currentIdx === -1) return;

            const lo = Math.min(startIdx, currentIdx);
            const hi = Math.max(startIdx, currentIdx);
            const newWorkerIds = activeWorkers.slice(lo, hi + 1).map(w => w.id);

            setDragWorkerIds(prev => {
                if (prev.length === newWorkerIds.length && prev.every((v, i) => v === newWorkerIds[i])) {
                    return prev;
                }
                return newWorkerIds;
            });
            setDragCells([startDateStr]);
        }
    }, [isDragging, dragDirection, activeWorkers]);

    const handleCellClick = useCallback((e, workerId, dateStr) => {
        setEditHolidayCell(null);
        if (isDragging) return;
        const cellRect = e.currentTarget.getBoundingClientRect();
        const containerRect = tableContainerRef.current?.getBoundingClientRect();
        const spaceBelow = window.innerHeight - cellRect.bottom;
        const showAbove = spaceBelow < 350;

        setEditCell({
            workerId,
            workerIds: [workerId],
            dateStr,
            dragDates: null,
            top: showAbove
                ? cellRect.top - (containerRect?.top || 0) + (tableContainerRef.current?.scrollTop || 0)
                : cellRect.bottom - (containerRect?.top || 0) + (tableContainerRef.current?.scrollTop || 0),
            left: cellRect.left - (containerRect?.left || 0) + (tableContainerRef.current?.scrollLeft || 0),
            showAbove
        });
    }, [isDragging]);

    const handleProjectNameMouseEnter = useCallback((e, project) => {
        if (!allProjectsSummary) return;
        const stats = allProjectsSummary.find(p => p.id === project.id);
        if (!stats) return;

        const rect = e.currentTarget.getBoundingClientRect();
        setHoverProjectStats({
            data: stats,
            foremanName: workers.find(w => w.id === stats.foreman_worker_id)?.name || '未設定',
            startDate: project.startDate,
            endDate: project.endDate,
            top: rect.top,
            left: rect.right
        });
    }, [allProjectsSummary, workers]);

    const handlePopupAssign = useCallback(async (projectId, title = null) => {
        if (!editCell) return;
        const dates = editCell.dragDates || [editCell.dateStr];
        const workerIds = editCell.workerIds && editCell.workerIds.length > 0 ? editCell.workerIds : [editCell.workerId];

        // 戻り値: 入れた件数（呼び出し側が有給の承認待ちの案内を出すかどうかに使う）
        try {
            let added;
            if (workerIds.length > 1) {
                // 列方向（縦）：単一日付・複数作業員へ展開
                const counts = await Promise.all(workerIds.map(wId => addAssignment(wId, dates[0], projectId, title)));
                added = counts.reduce((sum, n) => sum + (n || 0), 0);
            } else if (dates.length <= 1) {
                added = await addAssignment(editCell.workerId, dates[0], projectId, title);
            } else {
                added = await addAssignmentBatch(editCell.workerId, dates, projectId, title);
            }
            setEditCell(null);
            setDragCells([]);
            return added || 0;
        } catch (e) {
            console.error('配置登録エラー:', e);
            showToast('配置登録中にエラーが発生しました。', 'error');
            return 0;
        }
    }, [editCell, addAssignment, addAssignmentBatch, showToast]);

    const movePeriod = useCallback((weeks) => {
        setEditCell(null);
        setStartDate(prev => addDays(prev, weeks * 7));
    }, []);

    const goToToday = useCallback(() => {
        setEditCell(null);
        setStartDate(getMonday(new Date()));
    }, []);

    const getBarSpan = useCallback((project) => {
        if (!project.startDate || !project.endDate) return null;
        const pStart = new Date(project.startDate + 'T00:00:00');
        const pEnd = new Date(project.endDate + 'T00:00:00');
        const viewStart = startDate;
        const viewEnd = addDays(startDate, totalDays - 1);

        if (pEnd < viewStart || pStart > viewEnd) return null;

        const startIdx = Math.max(0, Math.round((pStart - viewStart) / (1000 * 60 * 60 * 24)));
        const endIdx = Math.min(totalDays - 1, Math.round((pEnd - viewStart) / (1000 * 60 * 60 * 24)));

        return { startIdx, endIdx, span: endIdx - startIdx + 1 };
    }, [startDate]);

    return {
        isLoading,
        assignments,
        setAssignments,
        taskRecords,
        barProjects,
        setBarProjects,
        companyHolidays,
        holidayMap,
        projectSuspensions,
        suspensionsByProject,
        editHolidayCell,
        setEditHolidayCell,
        editColorPopup,
        setEditColorPopup,
        editCell,
        setEditCell,
        isDragging,
        dragWorkerId,
        dragWorkerIds,
        dragCells,
        hoverProjectStats,
        setHoverProjectStats,
        clipboard,
        draggingGantt,
        startDate,
        setStartDate,
        totalDays,
        activeWorkers,
        customerMap,
        dateColumns,
        todayStr,
        projectMap,
        allProjects,
        assignmentLookup,
        taskRecordLookup,
        isHoliday,
        countWorkingDays,
        addWorkingDays,
        fetchAssignments,
        handleGanttPointerDown,
        handleActionDelete,
        handleActionCopy,
        handleActionCut,
        handleActionPaste,
        addAssignment,
        addAssignmentBatch,
        removeAssignment,
        updatePlannedCount,
        handleAssignmentReorder,
        handleProjectReorder,
        updateProjectColor,
        updateCompanyHoliday,
        handleCellMouseDown,
        handleCellMouseEnter,
        handleCellClick,
        handleProjectNameMouseEnter,
        handlePopupAssign,
        movePeriod,
        goToToday,
        getBarSpan,
        fetchAssignmentLookupForRange,
        popupRef,
        tableContainerRef,
        undo,
        canUndo: undoStack.length > 0
    };
}
