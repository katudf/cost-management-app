import { useEffect, useState } from 'react';
import { useToast } from '../components/Toast';
import { fetchWithCache, writeCache } from '../utils/offlineCache';
import { getStandardBreakDurations, resolveSavedBreakDurations } from '../utils/workTimeUtils';
import { fetchWorkerDailyBreakSettingsResult } from './useDailyReport';

const cacheKey = (workerId, date) => `worker-break-settings-${workerId}-${date}`;

/**
 * 作業員画面: その日の休憩設定。現場をまたいで共有するため、作業員・日付単位で読む。
 * @param {object} params
 * @param {{ id: number, name: string } | null} params.worker
 * @param {string} params.date 'YYYY-MM-DD'
 * @param {ReturnType<typeof import('./useRestoreCoordinator').useRestoreCoordinator>} params.restore
 * @returns
 * - breakSettings: 読み込んだ・変えた休憩（まだ無ければ null）。下書きにはこれを入れる
 * - effectiveBreakDurations: 計算と送信に使う休憩（breakSettings が無ければ標準）
 * - breakSettingsLoadFailed: 読み込めなかった（標準値で表示している）。そのまま送ると保存済みの休憩を標準値で上書きする
 */
export function useDailyBreakSettings({ worker, date, restore }) {
    const { showToast } = useToast();
    const [breakSettings, setBreakSettings] = useState(null);
    const [isLoadingBreakSettings, setIsLoadingBreakSettings] = useState(true);
    const [breakSettingsLoadFailed, setBreakSettingsLoadFailed] = useState(false);
    const [isBreakSettingsExpanded, setIsBreakSettingsExpanded] = useState(false);

    useEffect(() => {
        let active = true;
        setIsBreakSettingsExpanded(false);
        if (!worker || !date) {
            setBreakSettings(null);
            setIsLoadingBreakSettings(false);
            return () => { active = false; };
        }
        // 下書き復元で日付が切り替わった直後は、復元した休憩設定を保持する
        if (restore.consume('break', { date }).applied) {
            setIsLoadingBreakSettings(false);
            return () => { active = false; };
        }
        setIsLoadingBreakSettings(true);
        setBreakSettingsLoadFailed(false);
        setBreakSettings(null);
        const wasRestored = restore.trackLoad();
        fetchWithCache(cacheKey(worker.id, date), () => fetchWorkerDailyBreakSettingsResult(worker.name, date)).then(({ data }) => {
            if (!active) return;
            if (wasRestored()) return;
            setBreakSettings({ workerName: worker.name, date, durations: resolveSavedBreakDurations(data?.break_durations, date) });
        }).catch(error => {
            console.error('Daily break settings load error:', error);
            if (active) {
                setBreakSettingsLoadFailed(true);
                setBreakSettings({ workerName: worker.name, date, durations: getStandardBreakDurations(date) });
                showToast('休憩設定を読み込めませんでした。通信状態を確認してください。', 'error');
            }
        }).finally(() => { if (active) setIsLoadingBreakSettings(false); });
        return () => { active = false; };
    }, [worker, date]);

    /** 1つの休憩の長さ（分）を変える */
    const changeBreakDuration = (index, duration) => {
        setBreakSettings(current => {
            const durations = current?.workerName === worker.name && current?.date === date
                ? current.durations
                : getStandardBreakDurations(date);
            return { workerName: worker.name, date, durations: durations.map((value, i) => (i === index ? duration : value)) };
        });
    };
    /** 下書きの休憩を戻す（date は下書きの日付） */
    const restoreBreakSettings = (draftDate, breakDurations) => {
        setIsLoadingBreakSettings(false);
        setBreakSettingsLoadFailed(false);
        setBreakSettings({ workerName: worker.name, date: draftDate, durations: resolveSavedBreakDurations(breakDurations, draftDate) });
    };
    /**
     * 日報と一緒に保存した休憩を、端末のキャッシュと画面に反映する。
     * @param {string} savedDate 送信した日付
     * @param {number[]} durations
     * @param {boolean} isStillShown 送信した作業員・現場・日付をまだ表示しているか
     */
    const applySavedBreakSettings = (savedDate, durations, isStillShown) => {
        writeCache(cacheKey(worker.id, savedDate), { break_durations: durations });
        if (!isStillShown) return;
        setBreakSettings({ workerName: worker.name, date: savedDate, durations });
        setBreakSettingsLoadFailed(false);
    };

    const defaultBreakDurations = getStandardBreakDurations(date);
    const effectiveBreakDurations = breakSettings?.workerName === worker?.name && breakSettings?.date === date
        ? breakSettings.durations
        : defaultBreakDurations;

    return {
        breakSettings, defaultBreakDurations, effectiveBreakDurations, isLoadingBreakSettings, breakSettingsLoadFailed,
        isBreakSettingsExpanded, setIsBreakSettingsExpanded, changeBreakDuration, restoreBreakSettings, applySavedBreakSettings,
    };
}
