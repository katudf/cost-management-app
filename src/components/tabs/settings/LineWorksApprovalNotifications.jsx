import React, { useState, useEffect, useCallback } from 'react';
import { BellRing, Save, RefreshCw, AlertTriangle } from 'lucide-react';
import SaveStatus from '../../SaveStatus';
import { useToast } from '../../../components/Toast';
import { useUnsavedGuard } from '../../../hooks/useUnsavedGuard';
import {
    APPROVAL_NOTIFY_KEYS,
    fetchApprovalNotifySettings,
    saveApprovalNotifySettings,
    fetchRecentNotificationProblems,
} from '../../../features/lineworks/lineworksNotify';
import { errorReason } from '../../../utils/errorMessage';

/** 種類ごとの ON/OFF の表示（設計: docs/specs/lineworks-approval-notifications.md §3） */
const NOTIFY_OPTIONS = {
    lineworks_notify_approval_pending: {
        label: '残業・作業手当・有給の承認待ち',
        hint: '作業員が申請したら、承認する人（職長／現場管理者の 1 番目。有給は組織表の上長、いなければ事務・管理者）に送ります。有給は取得日の前日 9 時にまだ承認待ちなら催促します',
    },
    lineworks_notify_approval_result: {
        label: '残業・作業手当・有給の結果',
        hint: '承認されたら、申請した作業員に送ります。有給は却下・取り消しも送ります（本人が取り消したときは承認した人へ）',
    },
    lineworks_notify_estimate_request: {
        label: '見積の承認依頼',
        hint: '承認依頼が出たら、承認者に送ります',
    },
    lineworks_notify_estimate_result: {
        label: '見積の承認・差し戻し',
        hint: '承認または差し戻しされたら、依頼した担当者に送ります',
    },
    lineworks_notify_cert_expiry: {
        label: '資格の期限（月 1 回）',
        hint: '毎月 1 日の 9 時に、期限切れ・60 日以内に期限が来る資格の一覧を事務・管理者（LINE WORKS ID がある人）に送ります',
    },
};

const KIND_LABEL = {
    overtime_pending: '残業の承認待ち',
    allowance_pending: '作業手当の承認待ち',
    overtime_approved: '残業の承認済み',
    allowance_approved: '作業手当の承認済み',
    estimate_pending: '見積の承認依頼',
    estimate_approved: '見積の承認',
    estimate_returned: '見積の差し戻し',
    cert_expiry: '資格の期限',
    paid_leave_pending: '有給の承認待ち',
    paid_leave_approved: '有給の承認',
    paid_leave_rejected: '有給の却下',
    paid_leave_cancelled: '有給の取り消し',
    paid_leave_withdrawn: '有給の取り下げ',
    paid_leave_reminder: '有給の催促',
};

const formatDateTime = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * 承認の通知の設定（種類ごとの ON/OFF・本文に入れる URL）と、送れなかった通知の一覧。
 * @param {object} props
 * @param {boolean} props.enabled - LINE WORKS 通知全体の ON/OFF
 * @param {{id:number,name:string}[]} props.workers - 宛先の名前の表示用
 * @param {{id:number,name:string}[]} props.staff   - 宛先の名前の表示用
 */
const LineWorksApprovalNotifications = ({ enabled, workers, staff }) => {
    const { showToast } = useToast();

    const [flags, setFlags] = useState(() => Object.fromEntries(APPROVAL_NOTIFY_KEYS.map(k => [k, true])));
    const [urls, setUrls] = useState({ worker: '', admin: '' });
    const [savedUrls, setSavedUrls] = useState({ worker: '', admin: '' });
    const [savingUrls, setSavingUrls] = useState(false);
    const [savedAt, setSavedAt] = useState(null);
    const [problems, setProblems] = useState([]);
    const [loadingProblems, setLoadingProblems] = useState(false);

    const loadProblems = useCallback(async () => {
        setLoadingProblems(true);
        try {
            setProblems(await fetchRecentNotificationProblems());
        } catch (e) {
            console.error('送れなかった通知の取得エラー:', e);
            showToast('送れなかった通知の取得に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setLoadingProblems(false);
        }
    }, [showToast]);

    useEffect(() => {
        (async () => {
            try {
                const s = await fetchApprovalNotifySettings();
                setFlags(Object.fromEntries(APPROVAL_NOTIFY_KEYS.map(k => [k, s[k] ?? true])));
                const loadedUrls = { worker: s.lineworks_worker_app_url || '', admin: s.lineworks_admin_app_url || '' };
                setUrls(loadedUrls);
                setSavedUrls(loadedUrls);
            } catch (e) {
                console.error('承認の通知設定の取得エラー:', e);
                showToast('承認の通知設定の取得に失敗しました: ' + errorReason(e), 'error');
            }
        })();
        loadProblems();
    }, [loadProblems, showToast]);

    const handleToggle = async (key, next) => {
        setFlags(prev => ({ ...prev, [key]: next }));
        try {
            await saveApprovalNotifySettings({ [key]: next });
            showToast(`「${NOTIFY_OPTIONS[key].label}」の通知を${next ? 'ON' : 'OFF'}にしました`, 'success');
        } catch (e) {
            console.error('承認の通知設定の保存エラー:', e);
            setFlags(prev => ({ ...prev, [key]: !next }));
            showToast('設定の保存に失敗しました: ' + errorReason(e), 'error');
        }
    };

    const fillFromCurrentUrl = () => {
        const origin = window.location.origin;
        // 管理者画面宛ての通知は主に見積の通知なので、見積画面を直接開く URL にする
        // （資格の期限の通知は、lineworks-dispatch がこの URL を資格管理を開く URL に替えて付ける）
        setUrls({ worker: `${origin}/worker.html`, admin: `${origin}/?tab=estimate` });
    };

    const urlsChanged = urls.worker.trim() !== savedUrls.worker || urls.admin.trim() !== savedUrls.admin;
    useUnsavedGuard({ label: '通知に入れる URL', isDirty: urlsChanged, isSaving: savingUrls });
    const invalidUrl = [urls.worker, urls.admin].some(u => u.trim() && !/^https?:\/\//.test(u.trim()));

    const handleSaveUrls = async () => {
        if (invalidUrl) {
            showToast('URL は http:// または https:// で始めてください', 'error');
            return;
        }
        setSavingUrls(true);
        try {
            const next = { worker: urls.worker.trim(), admin: urls.admin.trim() };
            await saveApprovalNotifySettings({
                lineworks_worker_app_url: next.worker || null,
                lineworks_admin_app_url: next.admin || null,
            });
            setUrls(next);
            setSavedUrls(next);
            setSavedAt(new Date());
            showToast('通知に入れる URL を保存しました', 'success');
        } catch (e) {
            console.error('通知 URL の保存エラー:', e);
            showToast('保存に失敗しました: ' + errorReason(e), 'error');
        } finally {
            setSavingUrls(false);
        }
    };

    const recipientName = (p) => {
        // workers は在籍中の人だけ。退職した人・削除した人は名前を出せないので、番号だけ出す
        if (p.recipient_type === 'worker') {
            return workers.find(x => x.id === p.recipient_id)?.name ?? `（在籍していない作業員 #${p.recipient_id}）`;
        }
        return staff.find(x => x.id === p.recipient_id)?.name ?? `（担当者 #${p.recipient_id}）`;
    };

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-8 max-w-3xl">
            <div className="flex items-center justify-between mb-2">
                <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                    <BellRing size={18} className="text-blue-500" />
                    承認の通知
                </h3>
            </div>
            <p className="text-xs text-slate-400 mb-5">
                承認に関わることが起きたら、その都度 LINE WORKS で本人に知らせます。アプリ内の表示はそのまま出ます。
            </p>

            {!enabled && (
                <div className="mb-5 flex items-start gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    <AlertTriangle size={16} className="text-slate-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-slate-500">いまは「LINE WORKS 通知を有効にする」が OFF なので、どの通知も送りません。</p>
                </div>
            )}

            <div className="space-y-3">
                {APPROVAL_NOTIFY_KEYS.map(key => (
                    <label key={key} className="flex items-start gap-3 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={!!flags[key]}
                            onChange={e => handleToggle(key, e.target.checked)}
                            className="w-5 h-5 mt-0.5 accent-blue-600 shrink-0"
                        />
                        <span>
                            <span className="block text-sm font-bold text-slate-700">{NOTIFY_OPTIONS[key].label}</span>
                            <span className="block text-xs text-slate-400">{NOTIFY_OPTIONS[key].hint}</span>
                        </span>
                    </label>
                ))}
            </div>

            {/* 本文に入れる URL */}
            <div className="pt-6 mt-6 border-t border-slate-100">
                <div className="flex items-center justify-between mb-1">
                    <h4 className="text-sm font-bold text-slate-700">通知に入れる URL</h4>
                    <button
                        type="button"
                        onClick={fillFromCurrentUrl}
                        className="text-xs font-bold text-blue-600 hover:text-blue-700"
                    >
                        この画面の URL から入れる
                    </button>
                </div>
                <p className="text-xs text-slate-400 mb-3">通知の最後に付けます。空欄なら付けません。</p>
                <div className="space-y-2">
                    <label className="flex items-center gap-3">
                        <span className="w-36 shrink-0 text-sm font-bold text-slate-700">作業員画面</span>
                        <input
                            type="url"
                            value={urls.worker}
                            onChange={e => setUrls(prev => ({ ...prev, worker: e.target.value }))}
                            className="flex-1 min-w-0 border-2 border-slate-200 p-2 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500 transition"
                            placeholder="例: https://example.com/worker.html"
                        />
                    </label>
                    <label className="flex items-center gap-3">
                        <span className="w-36 shrink-0 text-sm font-bold text-slate-700">管理者画面（見積）</span>
                        <input
                            type="url"
                            value={urls.admin}
                            onChange={e => setUrls(prev => ({ ...prev, admin: e.target.value }))}
                            className="flex-1 min-w-0 border-2 border-slate-200 p-2 rounded-lg text-sm text-slate-700 outline-none focus:border-blue-500 transition"
                            placeholder="例: https://example.com/?tab=estimate"
                        />
                    </label>
                </div>
                <div className="flex items-center gap-4 pt-4">
                    <button
                        onClick={handleSaveUrls}
                        disabled={savingUrls || !urlsChanged}
                        className="bg-blue-600 text-white px-6 py-2.5 rounded-xl font-bold flex items-center gap-2 hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <Save size={16} />
                        {savingUrls ? '保存中...' : 'URL を保存'}
                    </button>
                    <SaveStatus isSaving={savingUrls} isDirty={urlsChanged} savedAt={savedAt} />
                </div>
            </div>

            {/* 送れなかった通知 */}
            <div className="pt-6 mt-6 border-t border-slate-100">
                <div className="flex items-center justify-between mb-1">
                    <h4 className="text-sm font-bold text-slate-700">送れなかった通知（新しい順に 20 件）</h4>
                    <button
                        type="button"
                        onClick={loadProblems}
                        disabled={loadingProblems}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition disabled:opacity-50"
                        aria-label="送れなかった通知を読み込み直す"
                        title="読み込み直す"
                    >
                        <RefreshCw size={16} className={loadingProblems ? 'animate-spin' : ''} />
                    </button>
                </div>
                <p className="text-xs text-slate-400 mb-3">
                    「宛先なし」は LINE WORKS ID が空の人です。「送り直し待ち」は 5 分おきに 3 回まで送り直します。「失敗」は 3 回送っても届かなかったものです。
                </p>
                {problems.length === 0 ? (
                    <div className="text-center text-sm text-slate-400 py-4">ありません</div>
                ) : (
                    <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                        {problems.map(p => (
                            <li key={p.id} className="py-2 text-sm">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`text-xs font-bold px-2 py-0.5 rounded ${p.status !== 'failed' ? 'bg-slate-100 text-slate-500' : p.attempts < 3 ? 'bg-amber-50 text-amber-600' : 'bg-red-50 text-red-600'}`}>
                                        {p.status !== 'failed' ? '宛先なし' : p.attempts < 3 ? `送り直し待ち（${p.attempts}回）` : `失敗（${p.attempts}回）`}
                                    </span>
                                    <span className="text-slate-400 text-xs">{formatDateTime(p.created_at)}</span>
                                    <span className="font-bold text-slate-700">{recipientName(p)}</span>
                                    <span className="text-slate-500">{KIND_LABEL[p.kind] ?? p.kind}</span>
                                </div>
                                {p.status === 'failed' && p.last_error && (
                                    <p className="text-xs text-red-500 mt-1 break-all">{p.last_error}</p>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
};

export default React.memo(LineWorksApprovalNotifications);
