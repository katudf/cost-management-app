import React, { useState } from 'react';
import { Bell, ChevronRight } from 'lucide-react';
import { useLeaveFeed } from '../../hooks/usePaidLeave';
import {
    leaveFeedMessage, leaveFeedDecider, formatLeaveFeedTime, isNewLeaveFeedItem, LEAVE_FEED_INITIAL_COUNT,
} from '../../utils/leaveFeedUtils';

/**
 * トップ画面の「お知らせ」の欄（docs/specs/paid-leave.md §15）。出来事が無ければ何も出さない（T4）。
 * @param {object} props
 * @param {Array} props.items groupLeaveFeed の結果（新しい順）
 * @param {string|null} props.seenAt 前回見た時刻（これより後に「新」）
 * @param {() => void} props.onOpen 行を押したとき（有給タブの「申請」を開く。T5）
 */
export const LeaveFeedSection = ({ items, seenAt, onOpen }) => {
    const [showAll, setShowAll] = useState(false);
    if (!items?.length) return null;
    const visible = showAll ? items : items.slice(0, LEAVE_FEED_INITIAL_COUNT);
    return (
        <section aria-label="お知らせ" className="mb-6 rounded-xl bg-white border-2 border-slate-200 overflow-hidden">
            <h2 className="flex items-center gap-2 px-5 py-3 text-base font-bold text-slate-800 border-b border-slate-200">
                <Bell size={18} className="text-slate-500" /> お知らせ
            </h2>
            <ul className="divide-y divide-slate-100">
                {visible.map(item => {
                    const isNew = isNewLeaveFeedItem(item, seenAt);
                    const decider = leaveFeedDecider(item);
                    return (
                        <li key={item.key}>
                            <button type="button" onClick={onOpen}
                                className="w-full flex items-center gap-3 px-5 py-3 text-left transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500">
                                <span className="w-7 shrink-0">
                                    {isNew && <span className="inline-block px-1.5 py-0.5 rounded bg-red-500 text-white text-[11px] font-bold leading-none">新</span>}
                                </span>
                                <span className="flex-1 min-w-0 text-sm md:text-base text-slate-800">
                                    <span className={isNew ? 'font-bold' : ''}>{leaveFeedMessage(item)}</span>
                                    {decider && <span className="ml-1 text-xs text-slate-500">（{decider}）</span>}
                                </span>
                                <span className="shrink-0 tabular-nums text-xs md:text-sm text-slate-500">{formatLeaveFeedTime(item.occurredAt)}</span>
                                <ChevronRight size={18} className="text-slate-400 shrink-0" />
                            </button>
                        </li>
                    );
                })}
            </ul>
            {items.length > LEAVE_FEED_INITIAL_COUNT && (
                <div className="px-5 py-2 border-t border-slate-100">
                    <button type="button" onClick={() => setShowAll(v => !v)} aria-expanded={showAll}
                        className="text-sm font-bold text-slate-600 hover:text-slate-900 underline underline-offset-2">
                        {showAll ? '閉じる' : `もっと見る（ほか ${items.length - visible.length} 件）`}
                    </button>
                </div>
            )}
        </section>
    );
};

/** 出来事を読んで「お知らせ」を出す。トップ画面に出ているあいだだけ置く（開いたとき・5 分おきに読む） */
const LeaveFeedPanel = ({ userKey, onOpen }) => {
    const { items, seenAt } = useLeaveFeed({ userKey });
    return <LeaveFeedSection items={items} seenAt={seenAt} onOpen={onOpen} />;
};

export default LeaveFeedPanel;
