import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { fetchCompanyHolidays } from './useCompanyHolidays';

/**
 * 日報の未提出者一覧（ロードマップ P1-6）用に、期間内の配置・日報・会社休日・現場名を取得する。
 * 判定は utils/unsubmittedReports.js の buildUnsubmittedList が行う（ここではデータの取得だけ）。
 *
 * 管理者・事務の画面（AdminApp の日報タブ）から使う。TaskRecords・Assignments・Projects は
 * 管理者・事務なら RLS で全件読める（配置表 useAssignmentState と同じ読み方）。
 */

/** 期間内の配置（現場の行と、休みなど現場なしの行の両方） */
export async function fetchAssignmentsInRange(from, to) {
    const { data, error } = await fetchAllPages(() => supabase
        .from('Assignments')
        .select('id, workerId, projectId, date, title')
        .gte('date', from)
        .lte('date', to)
        .order('date', { ascending: true })
        .order('id', { ascending: true }));
    if (error) throw error;
    return data || [];
}

/** 期間内の日報（作業員名・日付だけ） */
export async function fetchTaskRecordDaysInRange(from, to) {
    const { data, error } = await fetchAllPages(() => supabase
        .from('TaskRecords')
        .select('id, worker_name, date')
        .gte('date', from)
        .lte('date', to)
        .order('date', { ascending: true })
        .order('id', { ascending: true }));
    if (error) throw error;
    return data || [];
}

/** 現場ID → 表示名（短縮名を優先） */
export async function fetchProjectNamesByIds(ids) {
    const unique = [...new Set((ids || []).filter(id => id != null))];
    if (unique.length === 0) return new Map();
    const { data, error } = await supabase
        .from('Projects')
        .select('id, name, short_name')
        .in('id', unique);
    if (error) throw error;
    return new Map((data || []).map(p => [p.id, p.short_name || p.name]));
}

/**
 * @param {{ from: string, to: string, enabled?: boolean }} params 期間 'YYYY-MM-DD'（両端を含む）
 * @returns {{ assignments: Array, taskRecords: Array, companyHolidays: Array, projectNames: Map<number,string>, isLoading: boolean, error: Error|null, reload: () => Promise<void> }}
 */
export function useUnsubmittedReports({ from, to, enabled = true }) {
    const [state, setState] = useState({
        assignments: [],
        taskRecords: [],
        companyHolidays: [],
        projectNames: new Map(),
    });
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState(null);
    // 期間を素早く切り替えたとき、古い応答で新しい表示を上書きしない
    const seqRef = useRef(0);

    const reload = useCallback(async () => {
        if (!enabled || !from || !to) return;
        const seq = ++seqRef.current;
        setIsLoading(true);
        setError(null);
        try {
            const [assignments, taskRecords, companyHolidays] = await Promise.all([
                fetchAssignmentsInRange(from, to),
                fetchTaskRecordDaysInRange(from, to),
                fetchCompanyHolidays({ from, to }),
            ]);
            const projectNames = await fetchProjectNamesByIds(assignments.map(a => a.projectId));
            if (seq !== seqRef.current) return;
            setState({ assignments, taskRecords, companyHolidays, projectNames });
        } catch (e) {
            if (seq !== seqRef.current) return;
            console.error('日報の未提出者一覧の取得エラー:', e);
            setError(e);
        } finally {
            if (seq === seqRef.current) setIsLoading(false);
        }
    }, [from, to, enabled]);

    useEffect(() => {
        reload();
    }, [reload]);

    return { ...state, isLoading, error, reload };
}
