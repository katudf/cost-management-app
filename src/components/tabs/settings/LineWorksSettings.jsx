import React, { useState, useEffect, useCallback } from 'react';
import { MessageSquare, Save, Send, AlertTriangle } from 'lucide-react';
import SaveStatus from '../../SaveStatus';
import { useToast } from '../../../components/Toast';
import { useConfirm } from '../../../components/ConfirmProvider';
import { useUnsavedGuard } from '../../../hooks/useUnsavedGuard';
import {
    fetchLineWorksEnabled,
    saveLineWorksEnabled,
    fetchWorkerLineWorksIds,
    saveWorkerLineWorksId,
    sendLineWorksNotification,
    fetchStaffLineWorksIds,
    saveStaffLineWorksId,
} from '../../../features/lineworks/lineworksNotify';
import LineWorksApprovalNotifications from './LineWorksApprovalNotifications';
import { errorReason } from '../../../utils/errorMessage';

const LineWorksSettings = () => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();

    const [enabled, setEnabled] = useState(false);
    const [workers, setWorkers] = useState([]);
    // 入力中の値は workerId をキーにしたローカル状態で保持する（保存時にDBへ反映）
    const [draftIds, setDraftIds] = useState({});
    const [loaded, setLoaded] = useState(false);
    const [savingIds, setSavingIds] = useState(false);
    const [savedAt, setSavedAt] = useState(null);
    const [staffSavedAt, setStaffSavedAt] = useState(null);
    const [message, setMessage] = useState('');
    const [sending, setSending] = useState(false);
    // 担当者（事務・管理者）の LINE WORKS ID。見積の通知の宛先
    const [staff, setStaff] = useState([]);
    const [draftStaffIds, setDraftStaffIds] = useState({});
    const [savingStaffIds, setSavingStaffIds] = useState(false);
    const [staffLoadError, setStaffLoadError] = useState(false);

    const load = useCallback(async () => {
        try {
            // 担当者の ID は承認の通知のマイグレーションで足した列。読めなくても、作業員の ID と手動送信は使えるようにする
            const [isEnabled, workerRows, staffResult] = await Promise.all([
                fetchLineWorksEnabled(),
                fetchWorkerLineWorksIds(),
                fetchStaffLineWorksIds().then(
                    rows => ({ rows }),
                    error => ({ error }),
                ),
            ]);
            setEnabled(isEnabled);
            setWorkers(workerRows);
            setDraftIds(
                Object.fromEntries(workerRows.map(w => [w.id, w.lineworks_user_id || '']))
            );
            if (staffResult.error) {
                console.error('担当者の LINE WORKS ID の取得エラー:', staffResult.error);
                setStaffLoadError(true);
                showToast('担当者の LINE WORKS ID を読み込めませんでした: ' + errorReason(staffResult.error), 'error');
            } else {
                setStaffLoadError(false);
                setStaff(staffResult.rows);
                setDraftStaffIds(
                    Object.fromEntries(staffResult.rows.map(s => [s.id, s.lineworks_user_id || '']))
                );
            }
        } catch (e) {
            console.error('LINE WORKS設定の取得エラー:', e);
            showToast('LINE WORKS設定の取得に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setLoaded(true);
        }
    }, [showToast]);

    useEffect(() => { load(); }, [load]);

    const handleToggleEnabled = async (next) => {
        setEnabled(next);
        try {
            await saveLineWorksEnabled(next);
            showToast(next ? 'LINE WORKS通知を有効にしました' : 'LINE WORKS通知を無効にしました', 'success');
        } catch (e) {
            console.error('LINE WORKS有効設定の保存エラー:', e);
            setEnabled(!next);
            showToast('設定の保存に失敗しました: ' + errorReason(e), 'error');
        }
    };

    const changedWorkers = workers.filter(w => (draftIds[w.id] ?? '').trim() !== (w.lineworks_user_id || ''));
    const changedStaff = staff.filter(s => (draftStaffIds[s.id] ?? '').trim() !== (s.lineworks_user_id || ''));
    useUnsavedGuard({ label: 'LINE WORKS ID', isDirty: changedWorkers.length + changedStaff.length > 0, isSaving: savingIds || savingStaffIds });

    // 変更のあった作業員だけをまとめて保存する
    const handleSaveIds = async () => {
        const changed = changedWorkers;
        if (changed.length === 0) {
            showToast('変更はありません', 'info');
            return;
        }

        setSavingIds(true);
        try {
            for (const w of changed) {
                await saveWorkerLineWorksId(w.id, draftIds[w.id]);
            }
            setWorkers(prev => prev.map(w => (
                changed.some(c => c.id === w.id)
                    ? { ...w, lineworks_user_id: (draftIds[w.id] ?? '').trim() || null }
                    : w
            )));
            setSavedAt(new Date());
            showToast(`${changed.length}件の LINE WORKS ID を保存しました`, 'success');
        } catch (e) {
            console.error('LINE WORKS ID保存エラー:', e);
            showToast('保存に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setSavingIds(false);
        }
    };

    // 変更のあった担当者だけをまとめて保存する
    const handleSaveStaffIds = async () => {
        const changed = changedStaff;
        if (changed.length === 0) {
            showToast('変更はありません', 'info');
            return;
        }

        setSavingStaffIds(true);
        try {
            for (const s of changed) {
                await saveStaffLineWorksId(s.id, draftStaffIds[s.id]);
            }
            setStaff(prev => prev.map(s => (
                changed.some(c => c.id === s.id)
                    ? { ...s, lineworks_user_id: (draftStaffIds[s.id] ?? '').trim() || null }
                    : s
            )));
            setStaffSavedAt(new Date());
            showToast(`${changed.length}件の担当者の LINE WORKS ID を保存しました`, 'success');
        } catch (e) {
            console.error('担当者の LINE WORKS ID 保存エラー:', e);
            showToast('保存に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setSavingStaffIds(false);
        }
    };

    // 担当者の ID が空のとき、同じログインに紐づく作業員の ID を宛先に使う（通知の送信側と同じ決まり）
    const linkedWorkerId = (s) => {
        if (!s.auth_user_id) return '';
        // 送信側は保存済みの ID しか見ないので、作業員の欄の未保存の入力は使わない
        const w = workers.find(x => x.auth_user_id === s.auth_user_id);
        return (w?.lineworks_user_id ?? '').trim();
    };

    const targetCount = workers.filter(w => (draftIds[w.id] ?? '').trim()).length;

    const handleSend = async () => {
        if (!message.trim()) {
            showToast('メッセージを入力してください', 'error');
            return;
        }
        const ok = await confirm({
            title: 'LINE WORKS 通知の送信',
            message: `LINE WORKS ID が設定された作業員 ${targetCount} 名にメッセージを送信します。よろしいですか？`,
            confirmText: '送信する',
            variant: 'primary',
        });
        if (!ok) return;

        setSending(true);
        try {
            const result = await sendLineWorksNotification(message);
            if (result?.failedCount > 0) {
                const names = (result.failed || []).map(f => f.name).join('、');
                showToast(
                    `${result.sentCount}件送信しました。${result.failedCount}件失敗（${names}）`,
                    'error'
                );
            } else {
                showToast(`${result?.sentCount ?? 0}件のメッセージを送信しました`, 'success');
                setMessage('');
            }
        } catch (e) {
            console.error('LINE WORKS送信エラー:', e);
            showToast('送信に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setSending(false);
        }
    };

    return (
        <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 space-y-6">
            {/* 有効/無効 */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 max-w-3xl">
                <div className="flex items-center justify-between mb-6">
                    <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                        <MessageSquare className="text-blue-500" />
                        LINE WORKS 通知
                    </h3>
                    <p className="text-xs text-slate-400">Bot から作業員・担当者へ送ります</p>
                </div>

                <label className="flex items-center gap-3 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={enabled}
                        onChange={e => handleToggleEnabled(e.target.checked)}
                        className="w-5 h-5 accent-blue-600"
                    />
                    <span className="text-sm font-bold text-slate-700">LINE WORKS 通知を有効にする</span>
                </label>

                <div className="mt-4 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-4">
                    <AlertTriangle size={18} className="text-amber-500 shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-800 leading-relaxed">
                        認証情報（Client ID / Client Secret / Service Account / 秘密鍵 / Bot ID）は
                        Supabase Edge Functions の Secrets で管理します。この画面には入力しません。
                    </p>
                </div>
            </div>

            {/* 作業員のLINE WORKS ID */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 max-w-3xl">
                <div className="flex items-center justify-between mb-2">
                    <h3 className="text-base font-bold text-slate-800">作業員の LINE WORKS ID</h3>
                    <span className="text-xs text-slate-400">送信対象: {targetCount} 名</span>
                </div>
                <p className="text-xs text-slate-400 mb-5">
                    LINE WORKS のユーザーIDまたはメールアドレスを入力します。空欄の作業員は送信対象外です。
                </p>

                {!loaded ? (
                    <div className="text-center text-slate-400 py-8">読み込み中...</div>
                ) : workers.length === 0 ? (
                    <div className="text-center text-slate-400 py-8">在籍中の作業員がいません</div>
                ) : (
                    <>
                        <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                            {workers.map(w => (
                                <div key={w.id} className="flex items-center gap-3">
                                    <span className="w-28 shrink-0 text-sm font-bold text-slate-700 truncate" title={w.name}>
                                        {w.name}
                                    </span>
                                    <input
                                        type="text"
                                        value={draftIds[w.id] ?? ''}
                                        onChange={e => setDraftIds(prev => ({ ...prev, [w.id]: e.target.value }))}
                                        className="flex-1 border-2 border-slate-200 p-2 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500 transition"
                                        placeholder="例: taro@example.com"
                                        aria-label={`${w.name} の LINE WORKS ID`}
                                    />
                                </div>
                            ))}
                        </div>

                        <div className="flex items-center gap-4 pt-6 mt-6 border-t border-slate-100">
                            <button
                                onClick={handleSaveIds}
                                disabled={savingIds}
                                className="bg-blue-600 text-white px-8 py-3 rounded-xl font-bold flex items-center gap-2 hover:bg-blue-700 transition shadow-lg shadow-blue-100 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <Save size={18} />
                                {savingIds ? '保存中...' : 'LINE WORKS ID を保存'}
                            </button>
                            <SaveStatus isSaving={savingIds} isDirty={changedWorkers.length > 0} savedAt={savedAt} />
                        </div>
                    </>
                )}
            </div>

            {/* 担当者のLINE WORKS ID（見積の通知の宛先） */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 max-w-3xl">
                <h3 className="text-base font-bold text-slate-800 mb-2">担当者の LINE WORKS ID</h3>
                <p className="text-xs text-slate-400 mb-5">
                    見積の承認依頼・承認・差し戻しの通知の宛先です。作業員と同じログインの担当者は、空欄なら作業員の ID に送ります。
                </p>

                {!loaded ? (
                    <div className="text-center text-slate-400 py-8">読み込み中...</div>
                ) : staffLoadError ? (
                    <div className="text-center text-slate-400 py-8">
                        読み込めませんでした。承認の通知の DB 変更が本番に入っていない可能性があります。
                    </div>
                ) : staff.length === 0 ? (
                    <div className="text-center text-slate-400 py-8">担当者がいません</div>
                ) : (
                    <>
                        <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                            {staff.map(s => {
                                const fallback = linkedWorkerId(s);
                                return (
                                    <div key={s.id} className="flex items-center gap-3">
                                        <span className="w-28 shrink-0 text-sm font-bold text-slate-700 truncate" title={s.name}>
                                            {s.name}
                                        </span>
                                        <input
                                            type="text"
                                            value={draftStaffIds[s.id] ?? ''}
                                            onChange={e => setDraftStaffIds(prev => ({ ...prev, [s.id]: e.target.value }))}
                                            className="flex-1 min-w-0 border-2 border-slate-200 p-2 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500 transition"
                                            placeholder={fallback ? `空欄なら作業員の ID（${fallback}）` : '例: hanako@example.com'}
                                            aria-label={`${s.name} の LINE WORKS ID`}
                                        />
                                    </div>
                                );
                            })}
                        </div>

                        <div className="flex items-center gap-4 pt-6 mt-6 border-t border-slate-100">
                            <button
                                onClick={handleSaveStaffIds}
                                disabled={savingStaffIds}
                                className="bg-blue-600 text-white px-8 py-3 rounded-xl font-bold flex items-center gap-2 hover:bg-blue-700 transition shadow-lg shadow-blue-100 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <Save size={18} />
                                {savingStaffIds ? '保存中...' : '担当者の ID を保存'}
                            </button>
                            <SaveStatus isSaving={savingStaffIds} isDirty={changedStaff.length > 0} savedAt={staffSavedAt} />
                        </div>
                    </>
                )}
            </div>

            {/* 承認の通知 */}
            <LineWorksApprovalNotifications enabled={enabled} workers={workers} staff={staff} />

            {/* テスト送信 */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 max-w-3xl">
                <h3 className="text-base font-bold text-slate-800 mb-2">メッセージ送信</h3>
                <p className="text-xs text-slate-400 mb-5">
                    LINE WORKS ID を設定した在籍中の作業員全員へ、Bot からテキストを送信します。
                </p>

                <textarea
                    value={message}
                    onChange={e => setMessage(e.target.value)}
                    rows={5}
                    maxLength={1000}
                    className="w-full border-2 border-slate-200 p-3 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500 transition resize-y"
                    placeholder="例: 明日の朝礼は 7:30 からです。現場に直行してください。"
                />
                <div className="text-right text-xs text-slate-400 mt-1">{message.length} / 1000</div>

                <div className="pt-4">
                    <button
                        onClick={handleSend}
                        disabled={sending || !enabled || !message.trim() || targetCount === 0}
                        className="bg-emerald-600 text-white px-8 py-3 rounded-xl font-bold flex items-center gap-2 hover:bg-emerald-700 transition shadow-lg shadow-emerald-100 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <Send size={18} />
                        {sending ? '送信中...' : '送信する'}
                    </button>
                    {!enabled && (
                        <p className="text-xs text-slate-400 mt-2">送信するには上の「LINE WORKS 通知を有効にする」をONにしてください。</p>
                    )}
                </div>
            </div>
        </div>
    );
};

export default React.memo(LineWorksSettings);
