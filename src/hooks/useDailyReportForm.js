import { useCallback, useEffect, useReducer, useRef } from 'react';
import { dailyReportFormReducer, initialDailyReportForm } from '../utils/dailyReportForm';
import { moveTask } from '../utils/dailyReportTasks';
import { saveTaskOrder } from '../utils/taskOrderUtils';

/**
 * 作業員画面: 日報の入力フォーム（作業項目・協力業者・残業の理由・未送信の印）。
 * 変え方は dailyReportForm.ts の action にまとめてある。
 * @returns state の各値と dispatch、並び替え（端末にも順番を保存する）
 */
export function useDailyReportForm() {
    const [form, dispatchForm] = useReducer(dailyReportFormReducer, initialDailyReportForm);
    const tasksRef = useRef(form.tasks);
    useEffect(() => { tasksRef.current = form.tasks; }, [form.tasks]);

    /** fromId の作業項目を toId の位置へ動かす。並び順は作業員・現場ごとに端末へ保存する */
    const reorderTasks = useCallback((fromId, toId, projectId) => {
        const next = moveTask(tasksRef.current, fromId, toId);
        if (!next) return;
        dispatchForm({ type: 'TASKS_REORDERED', fromId, toId });
        saveTaskOrder(next, projectId);
    }, []);

    return { ...form, dispatchForm, reorderTasks };
}
