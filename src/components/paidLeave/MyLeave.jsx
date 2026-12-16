import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Loader2, Check, XCircle, AlertTriangle, Inbox, CalendarDays } from 'lucide-react';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import { PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_DECISION } from '../../utils/constants';
import { todayInJapan } from '../../utils/resignation';
import { LEAVE_KIND, LEAVE_PART_LABEL, formatShortDateWithDow } from '../../utils/leaveUtils';
import { summarizeBalances, formatDays, describeApprovalProgress, isShortForApproval } from '../../utils/paidLeaveUtils';
import {
    buildLeaveList, isLeaveDateEditable, leaveListFrom, leaveSelfDateRange, LEAVE_ITEM_STATUS_LABEL, requestOriginText,
} from '../../utils/leaveScreenUtils';
import {
    fetchMyEmployeeId, fetchPaidLeaveBalances, fetchPaidLeaveRequests, fetchPaidLeaveApprovalQueue,
    fetchWorkerNameMap, decidePaidLeave,
} from '../../hooks/usePaidLeave';
import { fetchWorkerLeaveFrom } from '../../hooks/useWorkerLeave';
import LeaveDayEditor from './LeaveDayEditor';

const ITEM_STATUS_STYLE = {
    registered: 'bg-indigo-100 text-indigo-800',
    no_request: 'bg-slate-100 text-slate-500',
    [PAID_LEAVE_REQUEST_STATUS.PENDING]: 'bg-amber-100 text-amber-800',
    [PAID_LEAVE_REQUEST_STATUS.APPROVED]: 'bg-green-100 text-green-800',
    [PAID_LEAVE_REQUEST_STATUS.REJECTED]: 'bg-red-100 text-red-700',
};

/**
 * 「自分の休み」（docs/specs/paid-leave.md §11）。作業員画面と管理者画面の両方で使う。
 * 有給・振休の入力（日付は 1 つの欄。保存すると配置表に入り、有給は承認待ち）、残日数、
 * 自分の休みの一覧（押すとその日を開く）、自分が決める承認待ち（承認・却下）。
 *
 * @param {object} props
 * @param {{ id: number, name: string }|null} [props.worker] 休みを入れる作業員。省略するとログイン中の本人（社員）
 * @param {boolean} [props.proxy] 代理入力中（担当者が worker の分を入れる）。承認待ちの一覧を出さない
 * @param {boolean} [props.unrestricted] 事務・管理者。日付の範囲と、当日以後の承認済みの変更を制限しない
 * @param {string|null} [props.initialDate] 最初に開く日（日報から開いたときはその日）
 * @param {() => void} [props.onChanged] 休みを保存したあと
 */
export default function MyLeave({ worker = null, proxy = false, unrestricted = false, initialDate = null, onChanged }) {
    const { showToast } = useToast();
    const { confirm, prompt } = useConfirm();
    const today = todayInJapan();
    const from = leaveListFrom(today);
    const [target, setTarget] = useState(worker);
    const [balances, setBalances] = useState([]);
    const [requests, setRequests] = useState([]);
    const [rows, setRows] = useState([]);
    const [queue, setQueue] = useState([]);
    const [names, setNames] = useState(new Map());
    const [isLoading, setIsLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [date, setDate] = useState(initialDate || today);

    const workerId = worker?.id ?? null;
    const workerName = worker?.name ?? null;

    const load = useCallback(async () => {
        setIsLoading(true);
        try {
            const [id, n, q] = await Promise.all([
                workerId ? Promise.resolve(workerId) : fetchMyEmployeeId(),
                fetchWorkerNameMap(),
                proxy ? Promise.resolve([]) : fetchPaidLeaveApprovalQueue(),
            ]);
            setNames(n);
            setQueue(q);
            if (!id) {
                setTarget(null);
                return;
            }
            setTarget(prev => (prev?.id === id ? prev : { id, name: workerName || n.get(id) || '' }));
            const [b, r, a] = await Promise.all([
                fetchPaidLeaveBalances(id),
                fetchPaidLeaveRequests({ workerId: id, from }),
                fetchWorkerLeaveFrom(id, from),
            ]);
            setBalances(b);
            setRequests(r);
            setRows(a);
        } catch (error) {
            console.error('休みの読み込みエラー:', error);
            showToast('休みの読み込みに失敗しました', 'error');
        } finally {
            setIsLoading(false);
        }
    }, [workerId, workerName, proxy, from, showToast]);

    useEffect(() => { load(); }, [load]);

    const handleSaved = useCallback(() => {
        load();
        onChanged?.();
    }, [load, onChanged]);

    const summary = useMemo(() => (target ? summarizeBalances(balances).get(target.id) || null : null), [balances, target]);
    const pendingDays = requests.filter(r => r.status === PAID_LEAVE_REQUEST_STATUS.PENDING).reduce((n, r) => n + Number(r.days), 0);
    const list = useMemo(() => buildLeaveList(rows, requests, today), [rows, requests, today]);
    const range = unrestricted ? null : leaveSelfDateRange(today);
    const editable = isLeaveDateEditable(date, today, unrestricted);

    const act = async (action, message) => {
        setBusy(true);
        try {
            const result = await action();
            if (message) showToast(typeof message === 'function' ? message(result) : message, 'success');
            await load();
            return true;
        } catch (error) {
            console.error('有給の操作エラー:', error);
            showToast(error?.message || '操作に失敗しました', 'error');
            return false;
        } finally {
            setBusy(false);
        }
    };

    const handleDecide = async (item, decision) => {
        let comment = null;
        if (decision === PAID_LEAVE_DECISION.REJECTED) {
            comment = await prompt({
                title: '有給の却下',
                message: `${item.worker_name} さんの ${item.leave_date}（${LEAVE_PART_LABEL[item.part]}）を却下します。理由を入れてください（本人に伝わります）。`,
                placeholder: '却下の理由',
                confirmText: '却下する',
            });
            if (comment === null) return;
            if (!comment.trim()) {
                showToast('却下の理由を入れてください', 'error');
                return;
            }
        } else if (isShortForApproval(item)) {
            const ok = await confirm({
                title: '残日数が足りません',
                message: `${item.worker_name} さんは使える残りが ${formatDays(item.available_days)} 日です。それでも承認しますか？`,
                confirmText: '承認する',
            });
            if (!ok) return;
        }
        act(() => decidePaidLeave(item.request_id, decision, comment), (result) => (
            result === PAID_LEAVE_REQUEST_STATUS.PENDING ? '承認しました（次の段の承認待ちになりました）'
                : result === PAID_LEAVE_REQUEST_STATUS.APPROVED ? '承認しました' : '却下しました'
        ));
    };

    const openDate = (d) => {
        setDate(d);
        document.getElementById('leave-day-editor')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    };

    if (isLoading && !target && queue.length === 0) {
        return <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-blue-500" /></div>;
    }

    return (
        <div className="space-y-5">
            {!proxy && queue.length > 0 && (
                <section className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                    <h3 className="font-bold text-amber-900 mb-2 flex items-center gap-2"><Inbox size={18} /> あなたが決める承認待ち（{queue.length}件）</h3>
                    <ul className="space-y-2">
                        {queue.map(item => (
                            <ApprovalQueueItem key={item.request_id} item={item} busy={busy} onDecide={handleDecide} />
                        ))}
                    </ul>
                </section>
            )}

            {!target ? (
                <p className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    社員として登録されていないため、自分の休みは使えません（担当者と社員のつなぎは管理者に頼んでください）。
                </p>
            ) : (
                <>
                    <section className="grid grid-cols-3 gap-2 text-center">
                        <div className="bg-blue-50 border border-blue-100 rounded-xl p-3">
                            <div className="text-[11px] font-bold text-blue-700">有給の残り</div>
                            <div className="text-2xl font-bold text-blue-900">{formatDays(summary?.remaining || 0)}<span className="text-sm ml-0.5">日</span></div>
                        </div>
                        <div className="bg-amber-50 border border-amber-100 rounded-xl p-3">
                            <div className="text-[11px] font-bold text-amber-700">承認待ち</div>
                            <div className="text-2xl font-bold text-amber-900">{formatDays(pendingDays)}<span className="text-sm ml-0.5">日</span></div>
                        </div>
                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                            <div className="text-[11px] font-bold text-slate-500">次に消える分</div>
                            <div className="text-sm font-bold text-slate-700 mt-1">
                                {summary?.nextExpiry ? <>{summary.nextExpiry.date}<br />{formatDays(summary.nextExpiry.days)} 日</> : 'なし'}
                            </div>
                        </div>
                    </section>

                    <section id="leave-day-editor" className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 scroll-mt-4">
                        <h3 className="font-bold text-slate-700 flex items-center gap-2"><CalendarDays size={18} className="text-amber-500" /> 休みを入れる・直す</h3>
                        <div className="flex flex-wrap items-center gap-2">
                            <input type="date" value={date} min={range?.min} max={range?.max}
                                onChange={(e) => setDate(e.target.value)}
                                aria-label="休みの日"
                                className="h-10 border-2 border-slate-200 rounded-lg px-2 font-bold text-slate-700 outline-none focus:border-amber-500" />
                            {date && <span className="text-sm font-bold text-slate-500">{formatShortDateWithDow(date)}</span>}
                        </div>
                        {!date ? (
                            <p className="text-xs text-slate-400">日付を選んでください。</p>
                        ) : !editable ? (
                            <p className="text-xs font-bold text-slate-600 bg-slate-100 border border-slate-200 rounded-lg px-3 py-2">
                                この日は休みの画面から直せません（入れられるのは {range.min} から {range.max} まで）。事務所に連絡してください。
                            </p>
                        ) : (
                            <LeaveDayEditor key={`${target.id}|${date}`} worker={target} date={date} today={today}
                                unrestricted={unrestricted} onSaved={handleSaved} />
                        )}
                    </section>

                    <section>
                        <h3 className="font-bold text-slate-700 mb-2">これからの休み</h3>
                        <LeaveList items={list.upcoming} empty="これからの休みはありません" names={names} onOpen={openDate} />
                    </section>
                    <section>
                        <h3 className="font-bold text-slate-700 mb-2">過去 60 日の休み</h3>
                        <LeaveList items={list.past} empty="過去 60 日の休みはありません" names={names} onOpen={openDate} />
                        <p className="text-[11px] text-slate-400 mt-2">それより前の休みは、事務所の管理簿で確かめられます。</p>
                    </section>
                </>
            )}
        </div>
    );
}

function LeaveList({ items, empty, names, onOpen }) {
    if (items.length === 0) return <p className="text-sm text-slate-400">{empty}</p>;
    return (
        <ul className="space-y-2">
            {items.map(item => <LeaveListItem key={item.key} item={item} names={names} onOpen={onOpen} />)}
        </ul>
    );
}

/** 自分の休みの 1 件。押すと入力欄にその日を開く */
export function LeaveListItem({ item, names, onOpen }) {
    const r = item.request;
    return (
        <li>
            <button type="button" onClick={() => onOpen(item.date)}
                className="w-full text-left bg-white border border-slate-200 rounded-lg p-3 text-sm hover:border-amber-300 transition">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-800">{formatShortDateWithDow(item.date)}</span>
                    <span className="font-bold text-slate-700">{item.kind}（{LEAVE_PART_LABEL[item.part]}）</span>
                    <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${ITEM_STATUS_STYLE[item.status]}`}>{LEAVE_ITEM_STATUS_LABEL[item.status]}</span>
                    {item.kind === LEAVE_KIND.SUBSTITUTE && item.substituteForDate && (
                        <span className="text-xs text-slate-500">振替元 {formatShortDateWithDow(item.substituteForDate)}</span>
                    )}
                    <span className="ml-auto text-xs font-bold text-amber-600">開く</span>
                </div>
                {r?.status === PAID_LEAVE_REQUEST_STATUS.PENDING && (
                    <p className="text-xs text-amber-700 mt-1">{describeApprovalProgress(r, names)}</p>
                )}
                {(r?.steps || []).filter(s => s.decision === PAID_LEAVE_DECISION.REJECTED && s.comment).map(s => (
                    <p key={s.step} className="text-xs text-red-600 mt-1">却下の理由：{s.comment}</p>
                ))}
            </button>
        </li>
    );
}

/** 自分が決める承認待ちの 1 件 */
export function ApprovalQueueItem({ item, busy, onDecide }) {
    const short = isShortForApproval(item);
    return (
        <li className="bg-white border border-amber-200 rounded-lg p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-bold text-slate-800">{item.worker_name}</span>
                <span className="font-bold text-slate-700">{item.leave_date}（{LEAVE_PART_LABEL[item.part]}）</span>
                <span className="text-xs text-slate-500">{requestOriginText(item)}</span>
                {item.step_count > 1 && <span className="text-xs text-slate-500">{item.step}/{item.step_count} 段目</span>}
                {item.proxy && <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">承認者なし（代わりに決める）</span>}
            </div>
            {item.reason && <p className="text-xs text-slate-500 mt-1">理由：{item.reason}</p>}
            <p className={`text-xs mt-1 font-bold ${short ? 'text-red-600' : 'text-slate-500'}`}>
                {short && <AlertTriangle size={12} className="inline mr-1" />}
                使える残り {formatDays(item.available_days)} 日{short ? '（残日数が足りません）' : ''}
            </p>
            <div className="flex gap-2 mt-2">
                <button type="button" disabled={busy} onClick={() => onDecide(item, PAID_LEAVE_DECISION.APPROVED)}
                    className="flex-1 h-10 rounded-lg text-sm font-bold bg-green-600 text-white disabled:opacity-50 flex items-center justify-center gap-1">
                    <Check size={16} /> 承認
                </button>
                <button type="button" disabled={busy} onClick={() => onDecide(item, PAID_LEAVE_DECISION.REJECTED)}
                    className="flex-1 h-10 rounded-lg text-sm font-bold bg-white border border-red-300 text-red-600 disabled:opacity-50 flex items-center justify-center gap-1">
                    <XCircle size={16} /> 却下
                </button>
            </div>
        </li>
    );
}
