import React from 'react';
import { CalendarDays } from 'lucide-react';
import { useNextAssignment } from '../../hooks/useNextAssignment';
import { formatDayLabel } from '../../utils/nextAssignment';

const PlanItem = ({ item }) => (
    <li>
        <div className="text-base font-black text-slate-800 leading-snug break-words">{item.name}</div>
        {item.departure && <div className="text-sm font-bold text-sky-700">会社出発 {item.departure}</div>}
        {item.mates?.length > 0 && <div className="text-xs text-slate-600">一緒の人: {item.mates.join('、')}</div>}
    </li>
);

/**
 * 作業員画面の上に出す「明日の現場」（docs/roadmap.md P2-4 / F-8）。配置表の自分の行から出す。
 * 明日に現場が無いときは、次に現場がある日も出す。
 * @param {object} props
 * @param {{ id: number }} props.worker
 * @param {object[]} props.workers 配置表に出す作業員
 * @param {number} props.refreshKey 変わったら読み直す
 * @param {() => void} props.onOpenChart 配置表を開く
 */
export default function NextAssignmentCard({ worker, workers, refreshKey, onOpenChart }) {
    const { status, plan, fromCache } = useNextAssignment({ workerId: worker.id, workers, refreshKey });
    const day = plan?.tomorrow;
    const emptyText = day?.isDayOff ? '休業日です' : '配置表にまだ入っていません';

    return (
        <section className="bg-white border border-sky-200 rounded-xl p-3 mb-4 shadow-sm" aria-label="明日の現場">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-sky-800">明日の現場{day && <span className="ml-1.5">{formatDayLabel(day.date)}</span>}</h2>
                <button type="button" onClick={onOpenChart}
                    className="shrink-0 min-h-[44px] -my-2 px-2 flex items-center gap-1 text-xs font-bold text-blue-700 hover:underline">
                    <CalendarDays size={16} aria-hidden="true" /> 配置表を見る
                </button>
            </div>
            {status === 'loading' && <p className="mt-1 text-sm text-slate-500">読み込み中…</p>}
            {status === 'error' && <p className="mt-1 text-sm font-bold text-slate-600">読み込めませんでした。電波の良いところで開き直してください。</p>}
            {status === 'ready' && (
                <>
                    {day.items.length > 0
                        ? <ul className="mt-1 space-y-1.5">{day.items.map(item => <PlanItem key={item.key} item={item} />)}</ul>
                        : <p className="mt-1 text-sm font-bold text-slate-600">{emptyText}</p>}
                    {day.event && <p className="mt-1 text-xs font-bold text-amber-800">会社の行事: {day.event}</p>}
                    {plan.next && (
                        <div className="mt-2 pt-2 border-t border-slate-100">
                            <h3 className="text-xs font-bold text-slate-600">次の現場 {formatDayLabel(plan.next.date)}</h3>
                            <ul className="mt-0.5 space-y-1.5">{plan.next.items.map(item => <PlanItem key={item.key} item={item} />)}</ul>
                        </div>
                    )}
                    {fromCache && <p className="mt-1 text-xs font-bold text-orange-700">前に読み込んだ内容です。変わっていることがあります。</p>}
                </>
            )}
        </section>
    );
}
