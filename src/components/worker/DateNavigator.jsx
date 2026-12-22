import React from 'react';
import { toDateStr } from '../../utils/dateUtils';

// 'YYYY-MM-DD' を days 日ずらす
const shiftDateStr = (dateStr, days) => {
    const d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return toDateStr(d);
};

/**
 * 作業日の表示と、前日・翌日への移動。
 * onChange には 'YYYY-MM-DD' を渡す（日付の欄を消したときは空文字）。
 */
export default function DateNavigator({ date, disabled, onChange }) {
    const dow = new Date(date + 'T00:00:00').getDay();
    const dowColor = dow === 0 ? 'text-red-600' : dow === 6 ? 'text-blue-600' : 'text-slate-700';

    return (
        <div className="bg-slate-100 border-b border-slate-200">
            <div className="max-w-lg mx-auto px-4 py-2 flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => onChange(shiftDateStr(date, -1))}
                    disabled={disabled}
                    aria-label="前日に移動"
                    title="前日に移動"
                    className="shrink-0 w-12 h-12 flex items-center justify-center bg-white border-2 border-blue-200 text-blue-600 rounded-xl font-bold text-lg active:scale-95 transition shadow-sm"
                >
                    ◀
                </button>
                <div className="relative flex-1 min-w-0">
                    <input type="date" value={date} aria-label="作業日" disabled={disabled}
                        onChange={(e) => onChange(e.target.value)}
                        className="w-full h-12 bg-white border-2 border-blue-200 text-slate-800 px-3 max-[359px]:px-2 rounded-xl font-bold text-lg max-[359px]:text-sm outline-none focus:border-blue-500 shadow-sm appearance-none" />
                    {!Number.isNaN(dow) && (
                        <span className={`absolute right-14 max-[359px]:right-10 top-1/2 -translate-y-1/2 pointer-events-none font-bold text-lg max-[359px]:text-sm ${dowColor}`} data-testid="selected-weekday">
                            ({'日月火水木金土'[dow]})
                        </span>
                    )}
                </div>
                <button
                    type="button"
                    onClick={() => onChange(shiftDateStr(date, 1))}
                    disabled={disabled}
                    aria-label="翌日に移動"
                    title="翌日に移動"
                    className="shrink-0 w-12 h-12 flex items-center justify-center bg-white border-2 border-blue-200 text-blue-600 rounded-xl font-bold text-lg active:scale-95 transition shadow-sm"
                >
                    ▶
                </button>
            </div>
        </div>
    );
}
