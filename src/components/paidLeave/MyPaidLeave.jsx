import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Loader2, Send, Check, XCircle, Undo2, AlertTriangle, Inbox } from 'lucide-react';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import {
    PAID_LEAVE_REQUEST_STATUS, PAID_LEAVE_REQUEST_STATUS_LABEL, PAID_LEAVE_REQUEST_SOURCE_LABEL, PAID_LEAVE_DECISION,
} from '../../utils/constants';
import { todayInJapan } from '../../utils/resignation';
import { LEAVE_PART, LEAVE_PART_LABEL } from '../../utils/leaveUtils';
import {
    summarizeBalances, formatDays, paidLeavePartDays, describeApprovalProgress, canSelfCancel,
    isShortForApproval, canSubmitPaidLeaveRequest,
} from '../../utils/paidLeaveUtils';
import {
    fetchMyEmployeeId, fetchPaidLeaveBalances, fetchPaidLeaveRequests, fetchPaidLeaveApprovalQueue, fetchPaidLeaveAvailable,
    fetchWorkerNameMap, requestPaidLeave, decidePaidLeave, withdrawPaidLeave, cancelPaidLeave,
} from '../../hooks/usePaidLeave';

const STATUS_STYLE = {
    [PAID_LEAVE_REQUEST_STATUS.PENDING]: 'bg-amber-100 text-amber-800',
    [PAID_LEAVE_REQUEST_STATUS.APPROVED]: 'bg-green-100 text-green-800',
    [PAID_LEAVE_REQUEST_STATUS.REJECTED]: 'bg-red-100 text-red-700',
    [PAID_LEAVE_REQUEST_STATUS.WITHDRAWN]: 'bg-slate-100 text-slate-500',
    [PAID_LEAVE_REQUEST_STATUS.CANCELLED]: 'bg-slate-100 text-slate-500',
};

const PARTS = Object.values(LEAVE_PART);
const EMPTY_FORM = { date: '', part: LEAVE_PART.FULL, reason: '' };

/**
 * 「自分の有給」（docs/specs/paid-leave.md §4.2）。作業員画面と管理者画面の両方で使う。
 * 残日数・事前の申請・自分の申請（取り下げ・取り消し）・自分が決める承認待ち（承認・却下）。
 * readOnly のとき（作業員画面の代理入力中）は見るだけ: 申請の入力と、取り下げ・取り消し・承認・却下のボタンを出さない
 */
export default function MyPaidLeave({ readOnly = false }) {
    const { showToast } = useToast();
    const { confirm, prompt } = useConfirm();
    const today = todayInJapan();
    const [myId, setMyId] = useState(null);
    const [balances, setBalances] = useState([]);
    const [requests, setRequests] = useState([]);
    const [queue, setQueue] = useState([]);
    const [names, setNames] = useState(new Map());
    const [isLoading, setIsLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(EMPTY_FORM);
    const [available, setAvailable] = useState(null);

    const load = useCallback(async () => {
        setIsLoading(true);
        try {
            const id = await fetchMyEmployeeId();
            setMyId(id);
            const [b, r, q, n] = await Promise.all([
                id ? fetchPaidLeaveBalances() : Promise.resolve([]),
                id ? fetchPaidLeaveRequests({ workerId: id }) : Promise.resolve([]),
                fetchPaidLeaveApprovalQueue(),
                fetchWorkerNameMap(),
            ]);
            setBalances(b);
            setRequests(r);
            setQueue(q);
            setNames(n);
        } catch (error) {
            console.error('有給の読み込みエラー:', error);
            showToast('有給の読み込みに失敗しました', 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast]);

    useEffect(() => { load(); }, [load]);

    // 申請する日に使える残り（承認待ちを引いた分）
    useEffect(() => {
        if (!myId || !form.date) {
            setAvailable(null);
            return undefined;
        }
        let active = true;
        fetchPaidLeaveAvailable(form.date)
            .then(v => { if (active) setAvailable(v); })
            .catch(error => console.error('使える残りの取得エラー:', error));
        return () => { active = false; };
    }, [myId, form.date, requests]);

    const summary = useMemo(() => summarizeBalances(balances).get(myId) || null, [balances, myId]);
    const pendingDays = requests.filter(r => r.status === PAID_LEAVE_REQUEST_STATUS.PENDING).reduce((n, r) => n + Number(r.days), 0);
    const needed = paidLeavePartDays(form.part);
    const isShort = available !== null && available < needed;
    const canSubmit = canSubmitPaidLeaveRequest({ date: form.date, part: form.part, available, busy });

    const act = async (action, message) => {
        // 代理入力中（見るだけ）は何もしない。ボタンも出さないが、念のため
        if (readOnly) return false;
        setBusy(true);
        try {
            const result = await action();
            if (message) showToast(typeof message === 'function' ? message(result) : message, 'success');
            await load();
            return true;
        } catch (error) {
            console.error('有給の操作エラー:', error);
            showToast(error.message || '操作に失敗しました', 'error');
            return false;
        } finally {
            setBusy(false);
        }
    };

    const handleRequest = (e) => {
        e.preventDefault();
        if (!form.date) {
            showToast('日付を選んでください', 'error');
            return;
        }
        act(() => requestPaidLeave(form.date, form.part, form.reason.trim()), '有給を申請しました。承認をお待ちください')
            .then(ok => { if (ok) setForm(EMPTY_FORM); });
    };

    const handleWithdraw = async (r) => {
        const ok = await confirm({ title: '申請の取り下げ', message: `${r.leave_date}（${LEAVE_PART_LABEL[r.part]}）の申請を取り下げますか？`, confirmText: '取り下げる' });
        if (ok) act(() => withdrawPaidLeave(r.id), '申請を取り下げました');
    };

    const handleCancel = async (r) => {
        const reason = await prompt({
            title: '有給の取り消し',
            message: `${r.leave_date}（${LEAVE_PART_LABEL[r.part]}）の有給を取り消します。配置表からも消えます。理由があれば入れてください。`,
            placeholder: '理由（任意）',
            confirmText: '取り消す',
        });
        if (reason !== null) act(() => cancelPaidLeave(r.id, reason.trim()), '有給を取り消しました');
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
                : result === PAID_LEAVE_REQUEST_STATUS.APPROVED ? '承認しました（配置表に入りました）' : '却下しました'
        ));
    };

    if (isLoading) {
        return <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-blue-500" /></div>;
    }

    return (
        <div className="space-y-5">
            {queue.length > 0 && (
                <section className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                    <h3 className="font-bold text-amber-900 mb-2 flex items-center gap-2"><Inbox size={18} /> あなたが決める承認待ち（{queue.length}件）</h3>
                    <ul className="space-y-2">
                        {queue.map(item => (
                            <ApprovalQueueItem key={item.request_id} item={item} busy={busy} onDecide={handleDecide} readOnly={readOnly} />
                        ))}
                    </ul>
                </section>
            )}

            {!myId ? (
                <p className="text-sm text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    社員として登録されていないため、自分の有給は使えません（担当者と社員のつなぎは管理者に頼んでください）。
                </p>
            ) : (
                <>
                    <section className="grid grid-cols-3 gap-2 text-center">
                        <div className="bg-blue-50 border border-blue-100 rounded-xl p-3">
                            <div className="text-[11px] font-bold text-blue-700">残り</div>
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

                    {!readOnly && <form onSubmit={handleRequest} className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                        <h3 className="font-bold text-slate-700">有給を申請する</h3>
                        <div className="flex flex-wrap gap-2">
                            <input type="date" min={today} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })}
                                aria-label="有給を取る日" className="h-10 border-2 border-slate-200 rounded-lg px-2 font-bold text-slate-700 outline-none focus:border-blue-500" />
                            <div className="flex gap-1" role="radiogroup" aria-label="時間帯">
                                {PARTS.map(part => (
                                    <button key={part} type="button" role="radio" aria-checked={form.part === part}
                                        onClick={() => setForm({ ...form, part })}
                                        className={`h-10 px-3 rounded-lg text-sm font-bold border ${form.part === part ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200'}`}>
                                        {LEAVE_PART_LABEL[part]}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <input type="text" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}
                            placeholder="理由（任意）" aria-label="申請の理由"
                            className="w-full h-10 border border-slate-200 rounded-lg px-2 text-sm outline-none focus:border-blue-500" />
                        {available !== null && (
                            <p className={`text-xs font-bold ${isShort ? 'text-red-600' : 'text-slate-500'}`}>
                                この日に使える残り {formatDays(available)} 日{isShort ? '（足りないため申請できません）' : ''}
                            </p>
                        )}
                        <button type="submit" disabled={!canSubmit}
                            className="w-full h-11 rounded-xl font-bold text-sm text-white bg-blue-600 disabled:bg-slate-200 disabled:text-slate-400 flex items-center justify-center gap-2">
                            <Send size={16} /> 申請する
                        </button>
                        <p className="text-[11px] text-slate-400">過ぎた日・急な休みは、日報の「この日の休み」から入れてください（あとで承認されます）。</p>
                    </form>}

                    <section>
                        <h3 className="font-bold text-slate-700 mb-2">自分の申請</h3>
                        {requests.length === 0 ? (
                            <p className="text-sm text-slate-400">申請はまだありません</p>
                        ) : (
                            <ul className="space-y-2">
                                {requests.map(r => (
                                    <MyRequestItem key={r.id} request={r} names={names} today={today} busy={busy}
                                        onWithdraw={handleWithdraw} onCancel={handleCancel} readOnly={readOnly} />
                                ))}
                            </ul>
                        )}
                    </section>
                </>
            )}
        </div>
    );
}

/** 自分が決める承認待ちの 1 件 */
export function ApprovalQueueItem({ item, busy, onDecide, readOnly = false }) {
    const short = isShortForApproval(item);
    return (
        <li className="bg-white border border-amber-200 rounded-lg p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-bold text-slate-800">{item.worker_name}</span>
                <span className="font-bold text-slate-700">{item.leave_date}（{LEAVE_PART_LABEL[item.part]}）</span>
                <span className="text-xs text-slate-500">{PAID_LEAVE_REQUEST_SOURCE_LABEL[item.source]}</span>
                {item.step_count > 1 && <span className="text-xs text-slate-500">{item.step}/{item.step_count} 段目</span>}
                {item.proxy && <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">承認者なし（代わりに決める）</span>}
            </div>
            {item.reason && <p className="text-xs text-slate-500 mt-1">理由：{item.reason}</p>}
            <p className={`text-xs mt-1 font-bold ${short ? 'text-red-600' : 'text-slate-500'}`}>
                {short && <AlertTriangle size={12} className="inline mr-1" />}
                使える残り {formatDays(item.available_days)} 日{short ? '（残日数が足りません）' : ''}
            </p>
            {!readOnly && <div className="flex gap-2 mt-2">
                <button type="button" disabled={busy} onClick={() => onDecide(item, PAID_LEAVE_DECISION.APPROVED)}
                    className="flex-1 h-10 rounded-lg text-sm font-bold bg-green-600 text-white disabled:opacity-50 flex items-center justify-center gap-1">
                    <Check size={16} /> 承認
                </button>
                <button type="button" disabled={busy} onClick={() => onDecide(item, PAID_LEAVE_DECISION.REJECTED)}
                    className="flex-1 h-10 rounded-lg text-sm font-bold bg-white border border-red-300 text-red-600 disabled:opacity-50 flex items-center justify-center gap-1">
                    <XCircle size={16} /> 却下
                </button>
            </div>}
        </li>
    );
}

/** 自分の申請の 1 件（承認待ちは取り下げ、承認済みで取得日より前は取り消し） */
export function MyRequestItem({ request: r, names, today, busy, onWithdraw, onCancel, readOnly = false }) {
    return (
        <li className="bg-white border border-slate-200 rounded-lg p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-800">{r.leave_date}（{LEAVE_PART_LABEL[r.part]}）</span>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${STATUS_STYLE[r.status]}`}>{PAID_LEAVE_REQUEST_STATUS_LABEL[r.status]}</span>
                <span className="text-xs text-slate-400">{PAID_LEAVE_REQUEST_SOURCE_LABEL[r.source]}</span>
                <div className="ml-auto flex gap-1">
                    {!readOnly && r.status === PAID_LEAVE_REQUEST_STATUS.PENDING && (
                        <button type="button" disabled={busy} onClick={() => onWithdraw(r)}
                            className="px-2 py-1 rounded-md text-xs font-bold border border-slate-200 text-slate-600 flex items-center gap-1 disabled:opacity-50">
                            <Undo2 size={12} /> 取り下げ
                        </button>
                    )}
                    {!readOnly && canSelfCancel(r, today) && (
                        <button type="button" disabled={busy} onClick={() => onCancel(r)}
                            className="px-2 py-1 rounded-md text-xs font-bold border border-red-200 text-red-600 disabled:opacity-50">
                            取り消す
                        </button>
                    )}
                </div>
            </div>
            {r.status === PAID_LEAVE_REQUEST_STATUS.PENDING && (
                <p className="text-xs text-amber-700 mt-1">{describeApprovalProgress(r, names)}</p>
            )}
            {r.steps.filter(s => s.decision === PAID_LEAVE_DECISION.REJECTED && s.comment).map(s => (
                <p key={s.step} className="text-xs text-red-600 mt-1">却下の理由：{s.comment}</p>
            ))}
            {r.cancel_reason && (
                <p className="text-xs text-slate-500 mt-1">
                    {r.status === PAID_LEAVE_REQUEST_STATUS.WITHDRAWN ? '取り下げ' : '取り消し'}の理由：{r.cancel_reason}
                </p>
            )}
        </li>
    );
}
