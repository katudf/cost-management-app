import React, { useState, useMemo, useEffect, useRef } from 'react';
import { AlertTriangle, RefreshCw, Edit3 } from 'lucide-react';
import IconButton from '../IconButton';
import { useToast } from '../Toast';
import { useUnsubmittedReports } from '../../hooks/useUnsubmittedReports';
import { todayInJapan } from '../../utils/resignation';
import {
    buildUnsubmittedList,
    listDates,
    normalizeRange,
    shiftDateStr,
    UNSUBMITTED_MAX_RANGE_DAYS,
} from '../../utils/unsubmittedReports';
import { errorReason } from '../../utils/errorMessage';

const DOW = ['日', '月', '火', '水', '木', '金', '土'];

/** '2026-12-09' → '12/9(水)' */
const formatDateLabel = (dateStr) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return `${m}/${d}(${DOW[dow]})`;
};

/**
 * 日報の未提出者一覧（ロードマップ P1-6）。
 * 配置表で現場に配置されているのに、その日の日報が1件も無い作業員を出す。催促の通知は送らない。
 * 当日の日報はその日のうちに出せばよいので、前日までを判定する（当日分は翌日から未提出になる）。
 * 判定の仕様は utils/unsubmittedReports.js の buildUnsubmittedList を参照。
 */
const UnsubmittedReportsPanel = ({ workers }) => {
    const { showToast } = useToast();
    const today = todayInJapan();
    // 判定する最後の日（前日）
    const lastDay = shiftDateStr(today, -1);
    const [range, setRange] = useState(() => ({ from: lastDay, to: lastDay }));
    const [showResigned, setShowResigned] = useState(false);

    // 画面を開いたまま日付が変わったら、前日で終わる期間を新しい前日にずらす（日数はそのまま）
    const prevLastDayRef = useRef(lastDay);
    useEffect(() => {
        const prev = prevLastDayRef.current;
        if (prev === lastDay) return;
        prevLastDayRef.current = lastDay;
        setRange(r => {
            if (r.to !== prev || !r.from || r.from > r.to) return r;
            const days = listDates(r.from, r.to).length;
            return { from: shiftDateStr(lastDay, -(days - 1)), to: lastDay };
        });
    }, [lastDay]);

    const { from, to } = useMemo(() => normalizeRange(range.from, range.to, lastDay), [range, lastDay]);
    const { assignments, taskRecords, companyHolidays, projectNames, isLoading, error, reload } =
        useUnsubmittedReports({ from, to });

    useEffect(() => {
        if (error) showToast('日報の未提出者一覧を読み込めませんでした（' + errorReason(error) + '）', 'error');
    }, [error, showToast]);

    const rows = useMemo(() => buildUnsubmittedList({
        dates: listDates(from, to),
        workers,
        assignments,
        taskRecords,
        companyHolidays,
        projectNames,
        includeResigned: showResigned,
        today,
    }), [from, to, workers, assignments, taskRecords, companyHolidays, projectNames, showResigned, today]);

    const setPreset = (days) => setRange({ from: shiftDateStr(lastDay, -(days - 1)), to: lastDay });

    return (
        <section className="bg-white rounded-xl border border-slate-200 shadow-sm mb-6" aria-label="日報の未提出者一覧">
            <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                    <AlertTriangle size={18} className="text-amber-500" /> 日報の未提出者
                    {!isLoading && (
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${rows.length > 0 ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
                            {rows.length > 0 ? `${rows.length}件` : 'なし'}
                        </span>
                    )}
                </h3>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <input
                        type="date"
                        value={range.from}
                        max={lastDay}
                        onChange={(e) => setRange(r => ({ ...r, from: e.target.value }))}
                        className="border border-slate-300 rounded-lg px-2 py-1"
                        aria-label="開始日"
                    />
                    <span className="text-slate-400">〜</span>
                    <input
                        type="date"
                        value={range.to}
                        max={lastDay}
                        onChange={(e) => setRange(r => ({ ...r, to: e.target.value }))}
                        className="border border-slate-300 rounded-lg px-2 py-1"
                        aria-label="終了日"
                    />
                    <button type="button" onClick={() => setPreset(1)} className="px-2 py-1 rounded-lg text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200">
                        前日
                    </button>
                    <button type="button" onClick={() => setPreset(7)} className="px-2 py-1 rounded-lg text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200">
                        直近7日
                    </button>
                    <label className="flex items-center gap-1 text-xs text-slate-600 cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={showResigned}
                            onChange={(e) => setShowResigned(e.target.checked)}
                            className="w-4 h-4 rounded accent-blue-600"
                        />
                        退職者も表示
                    </label>
                    <IconButton label="再読み込み" onClick={reload} disabled={isLoading}>
                        <RefreshCw size={16} className={isLoading ? 'animate-spin' : ''} />
                    </IconButton>
                </div>
            </div>
            {(from !== range.from || to !== range.to) && (
                <p className="px-4 pt-2 text-xs text-slate-500">
                    期間は{UNSUBMITTED_MAX_RANGE_DAYS}日までです。{formatDateLabel(from)}〜{formatDateLabel(to)} を表示しています。
                </p>
            )}
            <div className={`max-h-80 overflow-y-auto ${isLoading ? 'opacity-50' : ''}`}>
                {rows.length === 0 ? (
                    <p className="p-6 text-center text-sm text-slate-400 font-bold">
                        {isLoading ? '読み込み中…' : '配置されているのに日報が無い作業員はいません'}
                    </p>
                ) : (
                    <table className="w-full text-left text-sm">
                        <thead className="sticky top-0 bg-slate-50 text-slate-600 text-xs">
                            <tr>
                                <th className="p-2 pl-4 font-bold w-28">日付</th>
                                <th className="p-2 font-bold">作業員</th>
                                <th className="p-2 font-bold">配置された現場</th>
                                <th className="p-2 pr-4 font-bold w-28"></th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {rows.map(r => (
                                <tr key={`${r.date}-${r.workerId}`} className="hover:bg-slate-50">
                                    <td className="p-2 pl-4 whitespace-nowrap text-slate-700">
                                        {formatDateLabel(r.date)}
                                        {r.isHoliday && (
                                            <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-100 text-red-600" title="会社の休日・日曜に現場へ配置されています（休日出勤）">
                                                休日
                                            </span>
                                        )}
                                    </td>
                                    <td className="p-2 font-bold text-slate-800 whitespace-nowrap">
                                        {r.workerName}
                                        {r.resigned && (
                                            <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-200 text-slate-600">退職</span>
                                        )}
                                        {r.halfDayLeave && (
                                            <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">{r.halfDayLeave}</span>
                                        )}
                                    </td>
                                    <td className="p-2 text-slate-600">{r.projectNames.join('、')}</td>
                                    <td className="p-2 pr-4 text-right">
                                        <a
                                            href={`/worker.html?mode=worker&workerId=${r.workerId}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 transition"
                                            title={`${r.workerName}の日報編集画面を開く`}
                                        >
                                            <Edit3 size={12} /> 日報編集
                                        </a>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
        </section>
    );
};

export default UnsubmittedReportsPanel;
