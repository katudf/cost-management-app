import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { fetchWithCache } from '../utils/offlineCache';
import { NEXT_ASSIGNMENT_DAYS, buildNextAssignment, shiftDate } from '../utils/nextAssignment';
import { fetchCompanyHolidays } from './useCompanyHolidays';
import { useJapanToday } from './useJapanToday';

/**
 * 期間内の全員分の配置・会社の休日・現場の名前と会社出発の時刻（fetchWithCache に渡すため {data, error} で返す）。
 * 現場も毎回読む。画面を開いたままの端末に、変更前の出発時刻を出さないため（WorkerApp の現場一覧は起動時に1回読むだけ）。
 */
const fetchScheduleResult = async (from, to) => {
    try {
        const [{ data, error }, holidays, { data: projects, error: projectsError }] = await Promise.all([
            supabase.from('Assignments')
                .select('id, workerId, date, projectId, title, assignment_order')
                .gte('date', from).lte('date', to),
            fetchCompanyHolidays({ from, to }),
            supabase.from('projects_directory').select('id, name, actual_departure_time'),
        ]);
        if (error) throw error;
        if (projectsError) throw projectsError;
        return { data: { from, to, assignments: data || [], holidays, projects: projects || [] }, error: null };
    } catch (error) {
        return { data: null, error };
    }
};

/**
 * 作業員画面の「明日の現場」。配置表は夕方に変わることがあるので、画面に戻ったときと電波が戻ったときに読み直す。
 * @param {object} params
 * @param {number|undefined} params.workerId
 * @param {object[]} params.workers 配置表に出す作業員
 * @param {number} params.refreshKey 変わったら読み直す（休みを保存したとき）
 * @returns {{ status: 'loading'|'ready'|'error', plan: ReturnType<typeof buildNextAssignment>, fromCache: boolean }}
 */
export function useNextAssignment({ workerId, workers, refreshKey }) {
    const tomorrow = shiftDate(useJapanToday(), 1);
    const [state, setState] = useState({ schedule: null, fromCache: false, failed: false });

    useEffect(() => {
        let latest = 0;
        const load = async () => {
            const seq = ++latest;
            try {
                const { data, fromCache } = await fetchWithCache('worker-next-assignments',
                    () => fetchScheduleResult(tomorrow, shiftDate(tomorrow, NEXT_ASSIGNMENT_DAYS - 1)));
                if (seq === latest) setState({ schedule: data, fromCache, failed: false });
            } catch (error) {
                console.error('明日の現場の取得エラー:', error);
                if (seq === latest) setState(prev => ({ ...prev, fromCache: true, failed: true }));
            }
        };
        load();
        const onVisible = () => { if (document.visibilityState === 'visible') load(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('online', load);
        return () => {
            latest = -1;
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('online', load);
        };
    }, [tomorrow, refreshKey]);

    const plan = useMemo(
        () => buildNextAssignment({ tomorrow, workerId, schedule: state.schedule, workers }),
        [tomorrow, workerId, state.schedule, workers]
    );
    // 読めたのに明日が期間に無いのは、古いキャッシュ（何日も前の内容）しか無いとき
    const status = plan ? 'ready' : (state.failed || state.fromCache ? 'error' : 'loading');
    return { status, plan, fromCache: state.fromCache };
}
