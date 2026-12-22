import { useEffect, useRef, useState } from 'react';
import { useToast } from '../components/Toast';
import { fetchWithCache, writeCache } from '../utils/offlineCache';
import { formatTimeDisplay } from '../utils/workTimeUtils';
import { fetchDeparturesForWorker } from './useWorkerDepartures';

const cacheKey = (workerId, date) => `worker-departure-${workerId}-${date}`;
const stateKey = (workerId, date) => `${workerId}|${date}`;

/**
 * 作業員画面: 会社出発時間（遠方の現場の早出）。作業員・日付単位で読み、入力欄は選んでいる現場のものなら その時刻にする。
 * @param {object} params
 * @param {{ id: number, name: string } | null} params.worker
 * @param {string} params.date 'YYYY-MM-DD'
 * @param {string|number} params.projectId 選んでいる現場
 * @returns
 * - dayDeparture: この作業員・日付の行（WorkerDailyDepartures）。loaded が false の間・読めなかったときは、送信で出発時間に触れない
 * - departureInput: 入力欄（"HH:MM"。空は出発時間なし）
 */
export function useDayDeparture({ worker, date, projectId }) {
    const { showToast } = useToast();
    const [dayDeparture, setDayDeparture] = useState({ key: null, row: null, loaded: false });
    const [departureInput, setDepartureInput] = useState('');
    // 下書きから復元した出発時間。出発時間の読み込みで上書きしないよう、読み込み後に当てる
    const restoredRef = useRef(null);

    // 休憩設定と同じく、日付を切り替えたら読み直す
    useEffect(() => {
        if (!worker || !date) {
            setDayDeparture({ key: null, row: null, loaded: false });
            return undefined;
        }
        const key = stateKey(worker.id, date);
        let active = true;
        setDayDeparture({ key, row: null, loaded: false });
        fetchWithCache(cacheKey(worker.id, date),
            () => fetchDeparturesForWorker(worker.name, date, date)
                .then(rows => ({ data: rows[0] ?? null, error: null }))
                .catch(error => ({ data: null, error }))
        ).then(({ data, error }) => {
            if (!active) return;
            if (error) throw error;
            setDayDeparture({ key, row: data ?? null, loaded: true });
        }).catch(error => {
            console.error('Departure load error:', error);
            if (active) {
                setDayDeparture({ key, row: null, loaded: false });
                showToast('会社出発時間を読み込めませんでした。通信状態を確認してから、日付を選び直してください。', 'error');
            }
        });
        return () => { active = false; };
    }, [worker, date]);

    // 入力欄は、読み込んだ出発時間がこの現場（現場①）のものなら、その時刻にする
    useEffect(() => {
        const restored = restoredRef.current;
        if (restored && restored.date === date && String(restored.projectId) === String(projectId)) {
            // 復元先の作業員・日付の出発時間を読み終えてから入れる（切り替え直後は前の日付の状態が残っている）
            if (!dayDeparture.loaded || dayDeparture.key !== `${worker?.id}|${restored.date}`) return;
            restoredRef.current = null;
            setDepartureInput(restored.value || '');
            return;
        }
        const row = dayDeparture.row;
        setDepartureInput(row && String(row.project_id) === String(projectId)
            ? formatTimeDisplay(row.departure_time)
            : '');
    }, [dayDeparture, projectId, date, worker]);

    /** 下書きの出発時間を、出発時間の読み込みの後に入力欄へ戻す。出発時間を持たない古い下書きでは何もしない */
    const restoreDeparture = (draft) => {
        if (typeof draft.departureTime !== 'string') return;
        restoredRef.current = { date: draft.selectedDate, projectId: String(draft.selectedProjectId), value: draft.departureTime };
        // 同じ現場・日付なら、読み込み済みの出発時間の上にそのまま戻す（切り替えが無いので上の effect は走らない）
        if (draft.selectedDate === date && String(draft.selectedProjectId) === String(projectId) && dayDeparture.loaded
            && dayDeparture.key === stateKey(worker.id, draft.selectedDate)) {
            restoredRef.current = null;
            setDepartureInput(draft.departureTime);
        }
    };
    /**
     * 日報と一緒に保存した出発時間（DB が求めた移動時間を含む）を反映する。次の送信の版にもなる。
     * @param {string} savedDate 送信した日付
     * @param {object|null} row
     * @param {boolean} isStillShown 送信した作業員・現場・日付をまだ表示しているか
     */
    const applySavedDeparture = (savedDate, row, isStillShown) => {
        writeCache(cacheKey(worker.id, savedDate), row);
        if (isStillShown) setDayDeparture({ key: stateKey(worker.id, savedDate), row, loaded: true });
    };
    /** 現場の記録を消したあとに読み直す（DB で一緒に消えるため。古い版のまま送ると競合で止まる） */
    const reloadDeparture = async () => {
        const key = stateKey(worker.id, date);
        try {
            const [latest] = await fetchDeparturesForWorker(worker.name, date, date);
            writeCache(cacheKey(worker.id, date), latest ?? null);
            setDayDeparture({ key, row: latest ?? null, loaded: true });
        } catch (e) {
            console.error('Departure reload after delete failed:', e);
            setDayDeparture({ key, row: null, loaded: false });
            showToast('会社出発時間を読み込めませんでした。日付を選び直してください。', 'error');
        }
    };

    return { dayDeparture, departureInput, setDepartureInput, restoreDeparture, applySavedDeparture, reloadDeparture };
}
