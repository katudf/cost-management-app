import React, { useState } from 'react';
import { Bell, ChevronRight, Trash2, Loader2 } from 'lucide-react';
import { useLeaveFeed, deletePaidLeaveEvents } from '../../hooks/usePaidLeave';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import {
    leaveFeedMessage, leaveFeedDecider, formatLeaveFeedTime, isNewLeaveFeedItem, LEAVE_FEED_INITIAL_COUNT,
} from '../../utils/leaveFeedUtils';

/**
 * トップ画面の「お知らせ」の欄（docs/specs/paid-leave.md §15）。出来事が無ければ何も出さない（T4）。
 * @param {object} props
 * @param {Array} props.items groupLeaveFeed の結果（新しい順）
 * @param {string|null} props.seenAt 前回見た時刻（これより後に「新」）
 * @param {() => void} props.onOpen 行を押したとき（有給タブの「申請」を開く。T5）
 * @param {boolean} [props.canDelete] 選んで消せる（システム管理者だけ。T8）
 * @param {(items: Array) => Promise<boolean>} [props.onDelete] 選んだお知らせを消す。消せたら true
 */
export const LeaveFeedSection = ({ items, seenAt, onOpen, canDelete = false, onDelete }) => {
    const [showAll, setShowAll] = useState(false);
    const [selected, setSelected] = useState(() => new Set());
    const [deleting, setDeleting] = useState(false);
    if (!items?.length) return null;
    const visible = showAll ? items : items.slice(0, LEAVE_FEED_INITIAL_COUNT);
    // 読み直しで無くなったお知らせは、選んだままにしない
    const chosen = items.filter(item => selected.has(item.key));
    const toggle = (key) => setSelected(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
    });
    const handleDelete = async () => {
        if (!chosen.length || !onDelete) return;
        setDeleting(true);
        try {
            if (await onDelete(chosen)) setSelected(new Set());
        } finally {
            setDeleting(false);
        }
    };
    return (
        <section aria-label="お知らせ" className="mb-6 rounded-xl bg-white border-2 border-slate-200 overflow-hidden">
            <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-200">
                <h2 className="flex items-center gap-2 text-base font-bold text-slate-800">
                    <Bell size={18} className="text-slate-500" /> お知らせ
                </h2>
                {canDelete && chosen.length > 0 && (
                    <button type="button" onClick={handleDelete} disabled={deleting}
                        className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm font-bold border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50">
                        {deleting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} aria-hidden="true" />}
                        選んだお知らせを消す（{chosen.length} 件）
                    </button>
                )}
            </div>
            <ul className="divide-y divide-slate-100">
                {visible.map(item => {
                    const isNew = isNewLeaveFeedItem(item, seenAt);
                    const decider = leaveFeedDecider(item);
                    return (
                        <li key={item.key} className="flex items-center">
                            {canDelete && (
                                <input type="checkbox" checked={selected.has(item.key)} onChange={() => toggle(item.key)}
                                    aria-label={`${leaveFeedMessage(item)} を選ぶ`}
                                    className="ml-5 w-4 h-4 shrink-0 accent-red-600" />
                            )}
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

/**
 * 出来事を読んで「お知らせ」を出す。トップ画面に出ているあいだだけ置く（開いたとき・5 分おきに読む）。
 * canDelete（システム管理者）なら、選んで消せる。消すと全員の画面から消える（T8）。
 */
const LeaveFeedPanel = ({ userKey, onOpen, canDelete = false }) => {
    const { items, seenAt, reload } = useLeaveFeed({ userKey });
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const handleDelete = async (chosen) => {
        const ok = await confirm({
            title: 'お知らせを消す',
            message: `選んだお知らせ ${chosen.length} 件を消します。全員の画面から消え、元に戻せません。有給の申請そのものは消えません。`,
        });
        if (!ok) return false;
        try {
            await deletePaidLeaveEvents(chosen.flatMap(item => item.eventIds));
            showToast(`お知らせを ${chosen.length} 件消しました`, 'success');
            await reload();
            return true;
        } catch (error) {
            console.error('お知らせの削除エラー:', error);
            showToast('お知らせを消せませんでした', 'error');
            return false;
        }
    };
    return <LeaveFeedSection items={items} seenAt={seenAt} onOpen={onOpen} canDelete={canDelete} onDelete={handleDelete} />;
};

export default LeaveFeedPanel;
