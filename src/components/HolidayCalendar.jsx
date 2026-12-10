import React, { useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useToast } from './Toast';
import { useCompanyHolidays, deleteCompanyHoliday, upsertCompanyHoliday } from '../hooks/useCompanyHolidays';
import { isNonWorkingDay, isActualHoliday, COMPANY_EVENT, HOLIDAY_DESCRIPTION } from '../utils/holidayUtils';

const DOW_LABELS = ['日', '月', '火', '水', '木', '金', '土'];
const MONTH_NAMES = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

const HOLIDAY_TYPES = [
    { key: 'holiday', label: HOLIDAY_DESCRIPTION, color: '#FECACA', textColor: '#DC2626', description: null },
    { key: 'meeting', label: COMPANY_EVENT.MEETING, color: '#DCFCE7', textColor: '#15803d', description: COMPANY_EVENT.MEETING },
];

/** 配置表で自由記入された会社行事（このカレンダーからは選択不可・表示のみ） */
const FREE_TEXT_TYPE = { key: 'free', label: '自由記入', color: '#FDE68A', textColor: '#92400E' };

/** 休日レコードに対応する種別（表示色）を返す */
const getHolidayType = (holiday) => {
    if (isActualHoliday(holiday)) return HOLIDAY_TYPES[0];
    return HOLIDAY_TYPES.find(t => t.description === holiday.description) || FREE_TEXT_TYPE;
};

const HolidayCalendar = () => {
    const { showToast } = useToast();
    const [year, setYear] = useState(() => {
        const today = new Date();
        return today.getMonth() < 3 ? today.getFullYear() - 1 : today.getFullYear();
    });
    const [activeType, setActiveType] = useState('holiday');
    // 年度（4月〜翌3月）の範囲だけを取得する
    const { holidays, setHolidays, isLoading } = useCompanyHolidays({
        from: `${year}-04-01`,
        to: `${year + 1}-03-31`,
        onError: () => showToast('休日データの取得に失敗しました', 'error')
    });

    const getHoliday = (dateStr) => holidays.find(h => h.date === dateStr);

    const toggleDate = async (dateStr) => {
        const existing = getHoliday(dateStr);
        const typeInfo = HOLIDAY_TYPES.find(t => t.key === activeType);

        try {
            if (existing) {
                // 同じタイプなら削除、違うタイプなら切り替え
                const existingDesc = existing.description || null;
                const newDesc = typeInfo.description;
                if (existingDesc === newDesc) {
                    // 削除
                    await deleteCompanyHoliday(existing.id);
                    setHolidays(prev => prev.filter(h => h.id !== existing.id));
                } else {
                    // タイプ変更
                    const saved = await upsertCompanyHoliday({
                        id: existing.id,
                        date: dateStr,
                        description: newDesc
                    });
                    if (saved) setHolidays(prev => prev.map(h => h.id === existing.id ? saved : h));
                }
            } else {
                // 新規追加
                const saved = await upsertCompanyHoliday({
                    date: dateStr,
                    description: typeInfo.description
                });
                if (saved) setHolidays(prev => [...prev, saved]);
            }
        } catch (err) {
            console.error('休日更新エラー:', err);
            showToast('休日の更新に失敗しました', 'error');
        }
    };

    const getDateColor = (dateStr, dow) => {
        const h = getHoliday(dateStr);
        if (h) {
            return getHolidayType(h);
        }
        if (dow === 0) return { color: '#FEF2F2', textColor: '#DC2626' };
        if (dow === 6) return { color: '#EFF6FF', textColor: '#2563EB' };
        return null;
    };

    const renderMonth = (month) => {
        const firstDay = new Date(year, month, 1);
        const lastDay = new Date(year, month + 1, 0);
        const startDow = firstDay.getDay();
        const daysInMonth = lastDay.getDate();
        const displayYear = firstDay.getFullYear();
        const displayMonth = firstDay.getMonth();

        const cells = [];
        // 空白セル
        for (let i = 0; i < startDow; i++) {
            cells.push(<td key={`empty-${i}`} className="p-0"></td>);
        }
        // 日付セル
        for (let day = 1; day <= daysInMonth; day++) {
            const dow = (startDow + day - 1) % 7;
            const dateStr = `${displayYear}-${String(displayMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            const colorInfo = getDateColor(dateStr, dow);
            const holiday = getHoliday(dateStr);

            cells.push(
                <td
                    key={day}
                    onClick={() => toggleDate(dateStr)}
                    className="p-0 text-center cursor-pointer transition-all hover:scale-110 hover:shadow-md relative"
                    style={{
                        backgroundColor: holiday ? getHolidayType(holiday).color : (colorInfo?.color || 'transparent'),
                        borderRadius: '4px',
                    }}
                    title={holiday ? `${dateStr} - ${holiday.description || '休日'}（クリックで解除）` : `${dateStr}（クリックで設定）`}
                >
                    <div
                        className="w-8 h-8 flex items-center justify-center text-xs font-bold mx-auto"
                        style={{
                            color: holiday ? getHolidayType(holiday).textColor : (colorInfo?.textColor || '#334155'),
                        }}
                    >
                        {day}
                    </div>
                </td>
            );
        }

        // 行に分割
        const rows = [];
        for (let i = 0; i < cells.length; i += 7) {
            rows.push(
                <tr key={`row-${i}`}>
                    {cells.slice(i, i + 7).map((cell, idx) => cell || <td key={`pad-${idx}`} className="p-0"></td>)}
                    {/* 最後の行が7未満の場合にパディング */}
                    {i + 7 > cells.length && Array.from({ length: 7 - (cells.length - i) }).map((_, idx) => (
                        <td key={`tail-${idx}`} className="p-0"></td>
                    ))}
                </tr>
            );
        }

        // 休日・出勤日数の計算 (日曜 or 登録済み休日[会社行事除く])
        let monthlyHolidays = 0;
        for (let day = 1; day <= daysInMonth; day++) {
            const date = new Date(displayYear, displayMonth, day);
            const dateStr = `${displayYear}-${String(displayMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            const dow = date.getDay();
            const holiday = getHoliday(dateStr);
            if (isNonWorkingDay(dow, holiday)) {
                monthlyHolidays++;
            }
        }
        const monthlyWorkDays = daysInMonth - monthlyHolidays;

        return (
            <div key={month} className="bg-white rounded-lg border border-slate-200 p-3 shadow-sm hover:shadow-md transition-shadow flex flex-col">
                <div className="flex items-center justify-between mb-2">
                    <h4 className="text-sm font-bold text-slate-700">{MONTH_NAMES[displayMonth]}</h4>
                </div>
                <table className="w-full border-collapse mb-2 flex-grow">
                    <thead>
                        <tr>
                            {DOW_LABELS.map((d, i) => (
                                <th
                                    key={i}
                                    className="text-[10px] font-bold p-0.5 text-center"
                                    style={{ color: i === 0 ? '#DC2626' : i === 6 ? '#2563EB' : '#94A3B8' }}
                                >
                                    {d}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>{rows}</tbody>
                </table>
                <div className="mt-2 pt-2 border-t border-slate-100 flex justify-between text-[10px] font-bold">
                    <span className="text-red-500">休日 {monthlyHolidays}日</span>
                    <span className="text-slate-500 text-right">出勤 {monthlyWorkDays}日</span>
                </div>
            </div>
        );
    };

    const totalHolidays = holidays.length;

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 max-w-6xl mt-6">
            <div className="flex items-center justify-between mb-6">
                <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                    <CalendarDays className="text-red-500" />
                    会社休日カレンダー
                </h3>
                <div className="flex items-center gap-3">
                    {/* 年選択 */}
                    <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-1">
                        <button aria-label="前の年度" title="前の年度" 
                            onClick={() => setYear(y => y - 1)}
                            className="p-1.5 rounded-md hover:bg-white text-slate-500 transition shadow-sm"
                        >
                            <ChevronLeft size={16} />
                        </button>
                        <span className="text-sm font-bold text-slate-700 min-w-[70px] text-center">{year}年度</span>
                        <button aria-label="次の年度" title="次の年度" 
                            onClick={() => setYear(y => y + 1)}
                            className="p-1.5 rounded-md hover:bg-white text-slate-500 transition shadow-sm"
                        >
                            <ChevronRight size={16} />
                        </button>
                    </div>
                    <span className="text-xs text-slate-500 font-bold bg-slate-100 px-3 py-1.5 rounded-lg">
                        年間休日日数: {
                            Array.from({ length: 366 }).reduce((count, _, i) => {
                                const d = new Date(year, 3, i + 1); // 4/1から数える
                                if (d.getFullYear() > year + 1 || (d.getFullYear() === year + 1 && d.getMonth() >= 3 && d.getDate() > 31)) return count;
                                const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                                const holiday = getHoliday(dateStr);
                                if (isNonWorkingDay(d.getDay(), holiday)) return count + 1;
                                return count;
                            }, 0)
                        }日
                    </span>
                </div>
            </div>

            {/* タイプ選択 */}
            <div className="flex items-center gap-2 mb-4 bg-slate-50 rounded-lg p-3 border border-slate-100">
                <span className="text-xs font-bold text-slate-500 mr-2">クリック時の設定:</span>
                {HOLIDAY_TYPES.map(type => (
                    <button
                        key={type.key}
                        onClick={() => setActiveType(type.key)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition border ${
                            activeType === type.key
                                ? 'ring-2 ring-offset-1 shadow-sm'
                                : 'opacity-60 hover:opacity-100'
                        }`}
                        style={{
                            backgroundColor: type.color,
                            color: type.textColor,
                            borderColor: activeType === type.key ? type.textColor : 'transparent',
                            ringColor: type.textColor,
                        }}
                    >
                        {type.label}
                    </button>
                ))}
                <span className="text-[10px] text-slate-400 ml-2">※同じ種別のクリックで解除</span>
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center py-12">
                    <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                </div>
            ) : (
                <div className="grid grid-cols-3 gap-4">
                    {Array.from({ length: 12 }).map((_, i) => renderMonth(i + 3))}
                </div>
            )}

            {/* 凡例 */}
            <div className="mt-4 flex items-center gap-4 text-[11px] text-slate-500 border-t border-slate-100 pt-3">
                <span className="font-bold">凡例:</span>
                {[...HOLIDAY_TYPES, FREE_TEXT_TYPE].map(type => (
                    <div key={type.key} className="flex items-center gap-1.5">
                        <div className="w-4 h-4 rounded" style={{ backgroundColor: type.color, border: `1px solid ${type.textColor}40` }}></div>
                        <span>{type.label}</span>
                    </div>
                ))}
                <div className="flex items-center gap-1.5">
                    <div className="w-4 h-4 rounded" style={{ backgroundColor: '#EFF6FF', border: '1px solid #2563EB40' }}></div>
                    <span>土曜</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <div className="w-4 h-4 rounded" style={{ backgroundColor: '#FEF2F2', border: '1px solid #DC262640' }}></div>
                    <span>日曜</span>
                </div>
            </div>
        </div>
    );
};

export default React.memo(HolidayCalendar);
