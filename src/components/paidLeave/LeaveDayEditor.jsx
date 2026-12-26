import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Lock, Undo2 } from 'lucide-react';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import { fetchWorkerDayLeave, fetchSubstituteHolidayCandidates, saveWorkerDayLeave } from '../../hooks/useWorkerLeave';
import { fetchPaidLeaveAvailable, fetchPaidLeaveRequests, withdrawPaidLeave } from '../../hooks/usePaidLeave';
import {
    LEAVE_KIND, LEAVE_PART, LEAVE_PART_LABEL,
    parseLeaveTitle, validateLeaveEntries, leaveFormToEntries, leaveRowsToForm, isSameLeaveEntries,
    formatShortDateWithDow,
} from '../../utils/leaveUtils';
import { describeSaveError } from '../../utils/dailyReportSave';
import { formatDays, visibleRejectedRequests } from '../../utils/paidLeaveUtils';
import { evaluateLeaveChange, orphanPendingRequests, requestForLeaveRow, LEAVE_ITEM_STATUS_LABEL } from '../../utils/leaveScreenUtils';
import { PAID_LEAVE_REQUEST_STATUS } from '../../utils/constants';
import { errorReason } from '../../utils/errorMessage';

const STATUS_STYLE = {
    [PAID_LEAVE_REQUEST_STATUS.PENDING]: 'bg-amber-100 text-amber-800',
    [PAID_LEAVE_REQUEST_STATUS.APPROVED]: 'bg-green-100 text-green-800',
    [PAID_LEAVE_REQUEST_STATUS.REJECTED]: 'bg-red-100 text-red-700',
};

const MODES = [
    { value: 'none', label: 'なし' },
    { value: 'full', label: '終日' },
    { value: 'half', label: '半日' },
];

const remainingLabel = (remaining) => (remaining >= 1 ? '残り1日' : '残り半日');

/**
 * 「休み」画面の、1 日分の有給・振休の入力（docs/specs/paid-leave.md §11）。
 * 保存すると配置表に入り、有給は承認待ちになる（G2）。作業員・日付が変わったら呼び出し側で key を変えて作り直す。
 * - 今日以後の有給は、使える残りが足りなければ保存できない。過去の日は保存でき、承認者に知らせる（G2a）
 * - 承認済みの有給は、作業員本人は休む日の前日まで変えられる（G6。unrestricted の事務・代理入力は制限しない）
 *
 * @param {object} props
 * @param {{ id: number, name: string }} props.worker 休みを入れる作業員
 * @param {string} props.date 'YYYY-MM-DD'
 * @param {string} props.today 日本時間の今日
 * @param {boolean} props.unrestricted 事務・管理者（代理入力を含む）
 * @param {() => void} [props.onSaved] 保存したあと（一覧・残日数の取り直し）
 */
const LeaveDayEditor = ({ worker, date, today, unrestricted, onSaved }) => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const [savedRows, setSavedRows] = useState([]);
    const [form, setForm] = useState(() => leaveRowsToForm([]));
    const [candidates, setCandidates] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const [reason, setReason] = useState('');
    // 有給の使える残りと、その日の有給の申請。loaded になるまで保存させない（承認済みの固定が分からないため）
    const [paid, setPaid] = useState({ loaded: false, available: null, requests: [] });

    useEffect(() => {
        let active = true;
        setIsLoading(true);
        setLoadFailed(false);
        Promise.all([
            fetchWorkerDayLeave(worker.id, date),
            fetchSubstituteHolidayCandidates(worker, date),
        ]).then(([rows, cands]) => {
            if (!active) return;
            setSavedRows(rows);
            setForm(leaveRowsToForm(rows));
            setCandidates(cands);
        }).catch(error => {
            console.error('休みの読み込みエラー:', error);
            if (active) setLoadFailed(true);
        }).finally(() => { if (active) setIsLoading(false); });
        // 有給の残りと申請の状態（読めなくても休みの入力は止めない）
        Promise.all([
            fetchPaidLeaveAvailable(date, worker.id),
            fetchPaidLeaveRequests({
                workerId: worker.id, from: date, to: date,
                statuses: [PAID_LEAVE_REQUEST_STATUS.PENDING, PAID_LEAVE_REQUEST_STATUS.APPROVED, PAID_LEAVE_REQUEST_STATUS.REJECTED],
            }),
        ]).then(([available, requests]) => {
            if (active) setPaid({ loaded: true, available, requests });
        }).catch(error => {
            // 読めなくても入力は止めない（残り不足・承認済みの固定は DB が止める）
            console.error('有給の残りの取得エラー:', error);
            if (active) setPaid({ loaded: true, available: null, requests: [] });
        });
        return () => { active = false; };
    }, [worker, date, reloadKey]);

    const entries = useMemo(() => leaveFormToEntries(form), [form]);
    const isChanged = !isSameLeaveEntries(entries, savedRows);
    const validationError = useMemo(() => {
        const base = validateLeaveEntries(entries);
        if (base) return base;
        // 同じ振替元を午前・午後の両方に使うなど、残りを超える選び方
        const usage = {};
        entries.forEach(e => {
            if (!e.substitute_for_date) return;
            usage[e.substitute_for_date] = (usage[e.substitute_for_date] || 0) + parseLeaveTitle(e.title).weight;
        });
        const over = Object.entries(usage).find(([d, w]) => {
            const c = candidates.find(x => x.work_date === d);
            return c && w > c.remaining;
        });
        return over ? `振替元 ${formatShortDateWithDow(over[0])} は${remainingLabel(candidates.find(x => x.work_date === over[0]).remaining)}です。` : null;
    }, [entries, candidates]);

    // 有給の残り（入れ替えで消える分を戻して比べる）と、承認済みの固定（時間帯ごと）
    const { newPaidDays, availableForChange, paidShort, blockedByBalance, lockedParts, fullyLocked } = evaluateLeaveChange({
        entries, savedRows, requests: paid.requests, available: paid.available, date, today, unrestricted,
    });
    const isFuture = date >= today;
    const partLocked = lockedParts.length > 0;
    // 配置表に行のない承認待ちの申請（以前の事前の申請）。ここから取り下げられるようにする
    const orphans = orphanPendingRequests(paid.requests, savedRows);
    const rejectedRequests = visibleRejectedRequests(paid.requests);
    const savedSummary = savedRows.length > 0 ? savedRows.map(r => r.title).join('・') : 'なし';

    const setMode = (mode) => setForm(prev => ({ ...prev, mode }));
    const setSlot = (part, patch) => setForm(prev => ({ ...prev, [part]: { ...prev[part], ...patch } }));

    const handleSave = async () => {
        if (isSaving || validationError || !isChanged || fullyLocked || blockedByBalance || !paid.loaded) return;
        if (entries.length === 0) {
            const ok = await confirm({
                title: '休みの取り消し',
                message: `${formatShortDateWithDow(date)} の休み（${savedSummary}）を取り消します。配置表からも消えます。よろしいですか？`,
                confirmText: '取り消す',
            });
            if (!ok) return;
        }
        setIsSaving(true);
        try {
            const rows = await saveWorkerDayLeave(worker, date, entries, reason);
            showToast(rows.length > 0 ? `休み（${rows.map(r => r.title).join('・')}）を保存しました` : '休みを取り消しました', 'success');
            setReason('');
            setReloadKey(k => k + 1);
            onSaved?.();
        } catch (error) {
            console.error('休みの保存エラー:', error);
            showToast(describeSaveError(error, { action: '休みを保存' }), 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleWithdraw = async (r) => {
        const ok = await confirm({
            title: '申請の取り下げ',
            message: `${formatShortDateWithDow(r.leave_date)}（${LEAVE_PART_LABEL[r.part]}）の有給の申請を取り下げますか？`,
            confirmText: '取り下げる',
        });
        if (!ok) return;
        setIsSaving(true);
        try {
            await withdrawPaidLeave(r.id);
            showToast('申請を取り下げました', 'success');
            setReloadKey(k => k + 1);
            onSaved?.();
        } catch (error) {
            console.error('申請の取り下げエラー:', error);
            showToast(errorReason(error, '申請を取り下げられませんでした'), 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const renderKindButtons = (part) => {
        const slot = form[part];
        const partIsLocked = lockedParts.includes(part);
        const options = part === LEAVE_PART.FULL
            ? [LEAVE_KIND.PAID, LEAVE_KIND.SUBSTITUTE]
            : ['', LEAVE_KIND.PAID, LEAVE_KIND.SUBSTITUTE];
        return (
            <div className="flex gap-1.5" role="radiogroup" aria-label={`${LEAVE_PART_LABEL[part]}の休みの種別`}>
                {options.map(kind => {
                    const active = slot.kind === kind;
                    return (
                        <button key={kind || 'none'} type="button" role="radio" aria-checked={active}
                            onClick={() => setSlot(part, { kind })} disabled={partIsLocked}
                            className={`flex-1 h-10 rounded-lg text-sm font-bold border transition active:scale-95 disabled:opacity-60 ${active
                                ? 'bg-amber-500 text-white border-amber-500'
                                : 'bg-white text-slate-600 border-slate-200'}`}>
                            {kind || '出勤'}
                        </button>
                    );
                })}
            </div>
        );
    };

    const renderSubstituteSelect = (part) => {
        const slot = form[part];
        if (slot.kind !== LEAVE_KIND.SUBSTITUTE) return null;
        const hasCurrent = slot.substituteForDate && !candidates.some(c => c.work_date === slot.substituteForDate);
        return (
            <div className="mt-1.5">
                <select value={slot.substituteForDate || ''}
                    onChange={(e) => setSlot(part, { substituteForDate: e.target.value })}
                    aria-label={`${LEAVE_PART_LABEL[part]}の振休の振替元`}
                    className="w-full h-10 bg-white border-2 border-indigo-200 text-slate-800 px-2 rounded-lg font-bold text-sm outline-none focus:border-indigo-500">
                    <option value="">振替元（休日に出勤した日）を選ぶ...</option>
                    {hasCurrent && (
                        <option value={slot.substituteForDate}>{formatShortDateWithDow(slot.substituteForDate)}（候補外）</option>
                    )}
                    {candidates.map(c => (
                        <option key={c.work_date} value={c.work_date}>
                            {formatShortDateWithDow(c.work_date)} {remainingLabel(c.remaining)}
                        </option>
                    ))}
                </select>
                {candidates.length === 0 && (
                    <div className="text-[11px] font-bold text-slate-400 mt-1">
                        振替元がありません（日曜・会社の休日に日報を入れた日が振替元になります）
                    </div>
                )}
            </div>
        );
    };

    if (isLoading) {
        return <div className="flex justify-center py-4"><Loader2 className="w-5 h-5 text-amber-500 animate-spin" /></div>;
    }
    if (loadFailed) {
        return (
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                <span>休みを読み込めませんでした。</span>
                <button type="button" onClick={() => setReloadKey(k => k + 1)}
                    className="px-2 py-1 rounded-md bg-white border border-red-200">再読み込み</button>
            </div>
        );
    }

    const savedPaidRows = savedRows.filter(r => parseLeaveTitle(r.title)?.kind === LEAVE_KIND.PAID);

    return (
        <div className="flex flex-col gap-3">
            {savedPaidRows.length > 0 && (
                <div className="flex flex-col gap-1">
                    {savedPaidRows.map(r => {
                        const req = requestForLeaveRow({ ...r, date }, paid.requests);
                        return (
                            <div key={r.id} className="flex items-center gap-2 text-xs font-bold text-slate-600">
                                <span>保存済みの{r.title}</span>
                                <span className={`px-2 py-0.5 rounded-full ${req ? STATUS_STYLE[req.status] : 'bg-slate-100 text-slate-500'}`}>
                                    {LEAVE_ITEM_STATUS_LABEL[req ? req.status : 'no_request']}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
            {rejectedRequests.map(r => {
                const why = (r.steps || []).find(s => s.comment)?.comment;
                return (
                    <div key={r.id} className="text-[11px] font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                        この日の有給は却下されました{why ? `（理由：${why}）` : ''}。
                    </div>
                );
            })}

            {orphans.map(r => (
                <div key={r.id} className="flex items-center gap-2 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    <span className="flex-1">配置表に入っていない有給の申請（{LEAVE_PART_LABEL[r.part]}・承認待ち）があります。</span>
                    <button type="button" disabled={isSaving} onClick={() => handleWithdraw(r)}
                        className="px-2 py-1 rounded-md bg-white border border-amber-300 flex items-center gap-1 disabled:opacity-50">
                        <Undo2 size={12} aria-hidden="true" /> 取り下げ
                    </button>
                </div>
            ))}

            {fullyLocked ? (
                <div className="flex items-start gap-1.5 text-xs font-bold text-slate-600 bg-slate-100 border border-slate-200 rounded-lg px-3 py-2">
                    <Lock size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
                    承認済みのため変えられません。直すときは事務所に連絡してください。
                </div>
            ) : (
                <>
                    {partLocked && (
                        <div className="flex items-start gap-1.5 text-[11px] font-bold text-slate-600 bg-slate-100 border border-slate-200 rounded-lg px-3 py-2">
                            <Lock size={12} className="shrink-0 mt-0.5" aria-hidden="true" />
                            承認済みの{lockedParts.map(part => LEAVE_PART_LABEL[part]).join('・')}の有給は変えられません（直すときは事務所に連絡してください）。残りの時間帯は入れられます。
                        </div>
                    )}
                    <div className="flex gap-1.5" role="radiogroup" aria-label="休みの取り方">
                        {MODES.map(m => (
                            <button key={m.value} type="button" role="radio" aria-checked={form.mode === m.value}
                                onClick={() => setMode(m.value)} disabled={partLocked}
                                className={`flex-1 h-10 rounded-lg text-sm font-bold border transition active:scale-95 disabled:opacity-60 ${form.mode === m.value
                                    ? 'bg-slate-700 text-white border-slate-700'
                                    : 'bg-white text-slate-600 border-slate-200'}`}>
                                {m.label}
                            </button>
                        ))}
                    </div>

                    {form.mode === 'full' && (
                        <div>
                            {renderKindButtons(LEAVE_PART.FULL)}
                            {renderSubstituteSelect(LEAVE_PART.FULL)}
                        </div>
                    )}

                    {form.mode === 'half' && [LEAVE_PART.AM, LEAVE_PART.PM].map(part => (
                        <div key={part}>
                            <div className="text-xs font-bold text-slate-500 mb-1">
                                {LEAVE_PART_LABEL[part]}（{part === LEAVE_PART.AM ? '〜12:00' : '13:00〜'}）
                            </div>
                            {renderKindButtons(part)}
                            {renderSubstituteSelect(part)}
                        </div>
                    ))}

                    {newPaidDays > 0 && (
                        <>
                            {availableForChange !== null && (
                                <div className={`text-[11px] font-bold rounded-lg px-3 py-2 border ${paidShort ? 'text-red-700 bg-red-50 border-red-200' : 'text-slate-500 bg-slate-50 border-slate-200'}`}>
                                    有給の使える残り {formatDays(availableForChange)} 日（承認待ちを引いた日数）。
                                    {!paidShort && '保存すると承認待ちになり、上長が承認します。'}
                                    {blockedByBalance && '残りが足りないため保存できません。'}
                                    {paidShort && !isFuture && '残りが足りませんが、過ぎた日なので保存できます（承認者に確認されます）。'}
                                </div>
                            )}
                            <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200}
                                placeholder="有給の理由（任意）" aria-label="有給の理由"
                                className="w-full h-10 border border-slate-200 rounded-lg px-2 text-sm outline-none focus:border-blue-500" />
                        </>
                    )}

                    {isChanged && validationError && (
                        <div className="text-[11px] font-bold text-red-600">{validationError}</div>
                    )}

                    <button type="button" onClick={handleSave}
                        disabled={!isChanged || !!validationError || isSaving || blockedByBalance || !paid.loaded}
                        className="h-11 rounded-xl font-bold text-sm text-white bg-amber-500 disabled:bg-slate-200 disabled:text-slate-400 flex items-center justify-center gap-2 active:scale-95 transition">
                        {isSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                        {entries.length === 0 && savedRows.length > 0 ? '休みを取り消す' : '休みを保存'}
                    </button>
                    <div className="text-[10px] text-slate-400 leading-snug">
                        保存すると配置表に入ります。有給は承認待ちになり、上長が承認します。
                    </div>
                </>
            )}
        </div>
    );
};

export default LeaveDayEditor;
