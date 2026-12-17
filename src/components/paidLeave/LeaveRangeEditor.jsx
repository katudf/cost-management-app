import React, { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useToast } from '../Toast';
import { fetchWorkerLeaveFrom, saveWorkerLeaveRange } from '../../hooks/useWorkerLeave';
import { fetchPaidLeaveAvailable, fetchPaidLeaveRequests } from '../../hooks/usePaidLeave';
import { fetchCompanyHolidays } from '../../hooks/useCompanyHolidays';
import { formatShortDateWithDow } from '../../utils/leaveUtils';
import { describeSaveError } from '../../utils/dailyReportSave';
import { formatDays } from '../../utils/paidLeaveUtils';
import {
    buildRangePreview, summarizeRangeSelection, rangeInputError, formatLeaveRange, RANGE_DAY_STATE,
} from '../../utils/leaveScreenUtils';
import { PAID_LEAVE_REQUEST_STATUS } from '../../utils/constants';

/**
 * 「休み」画面の、期間でまとめて入れる有給（終日だけ。docs/specs/paid-leave.md §12）。
 * 始めの日と終わりの日を選ぶと 1 日ずつの一覧を出す。会社の休みは外し（C2）、休みの入った日は変えない（C3）。
 * 有給にする日はチェックで外せる。今日以後の日の合計が使える残りを超えると保存できない（C1・C8）。
 *
 * @param {object} props
 * @param {{ id: number, name: string }} props.worker 休みを入れる作業員
 * @param {string} props.today 日本時間の今日
 * @param {boolean} props.unrestricted 事務・管理者（代理入力を含む。日付の範囲を制限しない）
 * @param {string|null} [props.initialFrom] 始めの日の初期値
 * @param {() => void} [props.onSaved] 保存したあと（一覧・残日数の取り直し）
 */
const LeaveRangeEditor = ({ worker, today, unrestricted, initialFrom = null, onSaved }) => {
    const { showToast } = useToast();
    const [from, setFrom] = useState(initialFrom || '');
    const [to, setTo] = useState('');
    const [reason, setReason] = useState('');
    const [excluded, setExcluded] = useState(() => new Set());
    const [data, setData] = useState({ key: null, holidays: [], rows: [], requests: [], failed: false });
    const [available, setAvailable] = useState({ key: null, value: null });
    const [reloadKey, setReloadKey] = useState(0);
    const [isSaving, setIsSaving] = useState(false);

    const inputError = from || to ? rangeInputError(from, to, today, unrestricted) : null;
    const rangeKey = !inputError && from && to ? `${worker.id}|${from}|${to}|${reloadKey}` : '';

    useEffect(() => {
        if (!rangeKey) return undefined;
        let active = true;
        Promise.all([
            fetchCompanyHolidays({ from, to }),
            fetchWorkerLeaveFrom(worker.id, from, to),
            fetchPaidLeaveRequests({
                workerId: worker.id, from, to,
                statuses: [PAID_LEAVE_REQUEST_STATUS.PENDING, PAID_LEAVE_REQUEST_STATUS.APPROVED],
            }),
        ]).then(([holidays, rows, requests]) => {
            if (active) setData({ key: rangeKey, holidays, rows, requests, failed: false });
        }).catch(error => {
            console.error('期間の休みの読み込みエラー:', error);
            if (active) setData({ key: rangeKey, holidays: [], rows: [], requests: [], failed: true });
        });
        return () => { active = false; };
    }, [rangeKey, worker.id, from, to]);

    // 期間が変わったら、外した日を戻す
    useEffect(() => { setExcluded(new Set()); }, [from, to]);

    const loaded = !!rangeKey && data.key === rangeKey && !data.failed;
    const preview = useMemo(() => (loaded ? buildRangePreview({ from, to, ...data }) : []), [loaded, from, to, data]);
    const { selected, futureCount, firstFuture } = useMemo(
        () => summarizeRangeSelection(preview, excluded, today), [preview, excluded, today]);

    // 使える残り（今日以後の最初の日の時点。承認待ちを引いた日数）
    const availableKey = loaded && firstFuture ? `${rangeKey}|${firstFuture}` : '';
    useEffect(() => {
        if (!availableKey) return undefined;
        let active = true;
        fetchPaidLeaveAvailable(firstFuture, worker.id)
            .then(value => { if (active) setAvailable({ key: availableKey, value }); })
            .catch(error => {
                console.error('有給の残りの読み込みエラー:', error);
                if (active) setAvailable({ key: availableKey, value: null });
            });
        return () => { active = false; };
    }, [availableKey, firstFuture, worker.id]);

    const availableLoaded = !firstFuture || available.key === availableKey;
    const availableDays = firstFuture && availableLoaded ? available.value : null;
    const short = futureCount > 0 && availableDays !== null && futureCount > availableDays;

    const toggle = (date) => setExcluded(prev => {
        const next = new Set(prev);
        if (next.has(date)) next.delete(date); else next.add(date);
        return next;
    });

    const handleSave = async () => {
        if (isSaving || !loaded || selected.length === 0 || short || !availableLoaded) return;
        setIsSaving(true);
        try {
            await saveWorkerLeaveRange(worker, selected, reason);
            showToast(`有給を ${selected.length} 日入れました（承認待ち）`, 'success');
            setFrom('');
            setTo('');
            setReason('');
            onSaved?.();
        } catch (error) {
            console.error('期間の有給の保存エラー:', error);
            showToast(describeSaveError(error, { action: '有給を保存' }), 'error');
            setReloadKey(k => k + 1);
        } finally {
            setIsSaving(false);
        }
    };

    const dayClass = {
        [RANGE_DAY_STATE.PAID]: 'text-slate-700',
        [RANGE_DAY_STATE.HOLIDAY]: 'text-red-500',
        [RANGE_DAY_STATE.EXISTING]: 'text-slate-400',
    };

    return (
        <div className="flex flex-col gap-3">
            <p className="text-[11px] text-slate-500 leading-snug">
                続けて休む日を、有給（終日）でまとめて入れます。会社の休みとすでに休みの入った日は外します。
                振休や半日は「1日ずつ」で入れてください。
            </p>
            <div className="flex flex-wrap items-center gap-2">
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
                    aria-label="始めの日"
                    className="h-10 border-2 border-slate-200 rounded-lg px-2 font-bold text-slate-700 outline-none focus:border-amber-500" />
                <span className="text-sm font-bold text-slate-500">から</span>
                <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)}
                    aria-label="終わりの日"
                    className="h-10 border-2 border-slate-200 rounded-lg px-2 font-bold text-slate-700 outline-none focus:border-amber-500" />
                <span className="text-sm font-bold text-slate-500">まで</span>
            </div>

            {inputError && <p className="text-[11px] font-bold text-red-600">{inputError}</p>}
            {rangeKey && data.key === rangeKey && data.failed && (
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    <span>期間の休みを読み込めませんでした。</span>
                    <button type="button" onClick={() => setReloadKey(k => k + 1)}
                        className="px-2 py-1 rounded-md bg-white border border-red-200">再読み込み</button>
                </div>
            )}
            {rangeKey && data.key !== rangeKey && (
                <div className="py-4 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
            )}

            {loaded && (
                <>
                    <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100" aria-label={`${formatLeaveRange(from, to)}の日ごとの扱い`}>
                        {preview.map(day => (
                            <li key={day.date} className="flex items-center gap-2 px-3 py-2 text-sm">
                                {day.state === RANGE_DAY_STATE.PAID ? (
                                    <label className="flex items-center gap-2 w-full cursor-pointer">
                                        <input type="checkbox" checked={!excluded.has(day.date)} onChange={() => toggle(day.date)}
                                            className="w-4 h-4 accent-amber-500" />
                                        <span className={`font-bold ${dayClass[day.state]}`}>{formatShortDateWithDow(day.date)}</span>
                                        <span className={`ml-auto text-xs font-bold ${excluded.has(day.date) ? 'text-slate-400' : 'text-amber-700'}`}>
                                            {excluded.has(day.date) ? '入れない' : '有給'}
                                        </span>
                                    </label>
                                ) : (
                                    <>
                                        <input type="checkbox" checked={false} disabled aria-label={`${day.date}は入れられません`} className="w-4 h-4" />
                                        <span className={`font-bold ${dayClass[day.state]}`}>{formatShortDateWithDow(day.date)}</span>
                                        <span className="ml-auto text-xs text-slate-400">
                                            {day.state === RANGE_DAY_STATE.HOLIDAY ? '会社の休みのため外す' : `入力済み（${day.note}）`}
                                        </span>
                                    </>
                                )}
                            </li>
                        ))}
                    </ul>

                    <div className={`text-[11px] font-bold rounded-lg px-3 py-2 border ${short ? 'text-red-700 bg-red-50 border-red-200' : 'text-slate-600 bg-slate-50 border-slate-200'}`}>
                        有給 {selected.length} 日
                        {futureCount > 0 && futureCount < selected.length && `（うち今日以後 ${futureCount} 日）`}
                        {futureCount > 0 && availableDays !== null && ` ／ 使える残り ${formatDays(availableDays)} 日（承認待ちを引いた日数）`}
                        {short && '。残りが足りないため保存できません。日を減らしてください。'}
                        {selected.length > futureCount && '。過ぎた日は、残りが足りなくても入れられます（承認者に確認されます）。'}
                    </div>

                    <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200}
                        placeholder="有給の理由（任意。すべての日に付きます）" aria-label="有給の理由"
                        className="w-full h-10 border border-slate-200 rounded-lg px-2 text-sm outline-none focus:border-blue-500" />

                    <button type="button" onClick={handleSave}
                        disabled={isSaving || selected.length === 0 || short || !availableLoaded}
                        className="h-11 rounded-xl font-bold text-sm text-white bg-amber-500 disabled:bg-slate-200 disabled:text-slate-400 flex items-center justify-center gap-2 active:scale-95 transition">
                        {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                        {selected.length > 0 ? `有給を ${selected.length} 日まとめて入れる` : '有給にする日がありません'}
                    </button>
                    <div className="text-[10px] text-slate-400 leading-snug">
                        保存すると配置表に入ります。承認待ちになり、上長がまとめて承認します。
                    </div>
                </>
            )}
        </div>
    );
};

export default LeaveRangeEditor;
