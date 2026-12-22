import { useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import { fetchWithCache } from '../utils/offlineCache';
import { workerDailyRecordsCacheKey } from '../utils/workerAppSelectors';
import { fetchWorkerDailyRecordsResult } from './useDailyReport';

/**
 * 作業員画面: その作業員・その日の全現場の実績（docs/specs/worker-daily-report-refactor.md §5.3）。
 * 作業員・日付を切り替えたら前の分を消し、遅れて届いた前の作業員・日付の応答は捨てる
 * （残すと別の人・別の日の入力済みチップや重複警告が出て、チップの × で今の作業員の記録を消せてしまう）。
 * @param {object} params
 * @param {{ id: number, name: string } | null} params.worker
 * @param {string} params.date 'YYYY-MM-DD'
 * @param {(rows: object[], options?: { overwrite?: boolean }) => void} params.rememberRecordVersions 行の版を覚える（同一性を保つこと）
 * @returns recordsKey は records がどの作業員・日付の分か（`${workerId}|${date}`）。読み込み中・失敗時は null
 */
export function useWorkerDayRecords({ worker, date, rememberRecordVersions }) {
    const { showToast } = useToast();
    const [records, setRecords] = useState([]);
    const [recordsKey, setRecordsKey] = useState(null);

    useEffect(() => {
        setRecords([]);
        setRecordsKey(null);
        if (!worker || !date) return undefined;
        let active = true;
        const fetch = async () => {
            try {
                const { data } = await fetchWithCache(workerDailyRecordsCacheKey(worker.id, date),
                    () => fetchWorkerDailyRecordsResult(worker.name, date)
                );
                if (!active) return;
                setRecords(data || []);
                setRecordsKey(`${worker.id}|${date}`);
                // 休憩の再計算で書き換える他の現場の行の版（この現場の行は、現場の読み込みで覚えた値を優先する）
                rememberRecordVersions(data, { overwrite: false });
            } catch (e) {
                console.error(e);
                if (active) showToast('この日の他の現場の入力を読み込めませんでした。本日合計と時間の重複の確認に含まれていません。', 'warning');
            }
        };
        fetch();
        return () => { active = false; };
    }, [worker, date]);

    return { records, setRecords, recordsKey, setRecordsKey };
}
