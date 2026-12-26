import React, { useCallback, useEffect, useState } from 'react';
import { Bug, RefreshCw } from 'lucide-react';
import { useToast } from '../../Toast';
import { useClientErrors, MAX_CLIENT_ERRORS } from '../../../hooks/useClientErrors';
import { parseUserAgent } from '../../../utils/userAgent';
import { errorReason } from '../../../utils/errorMessage';
import { CLIENT_ERROR_KIND, CLIENT_ERROR_KIND_LABEL, CLIENT_ERROR_SCREEN_LABEL } from '../../../utils/constants';

const KIND_STYLE = {
    [CLIENT_ERROR_KIND.CRASH]: 'bg-red-100 text-red-700',
    [CLIENT_ERROR_KIND.UNHANDLED]: 'bg-amber-100 text-amber-800',
    [CLIENT_ERROR_KIND.HANDLED]: 'bg-slate-100 text-slate-600',
};

/** 画面で起きたエラーの一覧（システム管理者のみ表示。docs/specs/client-errors.md） */
const ClientErrors = () => {
    const { showToast } = useToast();
    const { errors, loading, reload } = useClientErrors();
    const [openId, setOpenId] = useState(null);

    const load = useCallback(async () => {
        try {
            await reload();
        } catch (e) {
            console.error('エラーの記録の取得に失敗しました', e);
            showToast('エラーの記録を読み込めませんでした: ' + errorReason(e), 'error');
        }
    }, [reload, showToast]);

    useEffect(() => { load(); }, [load]);

    return (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
                <div>
                    <h3 className="flex items-center gap-2 text-lg font-bold text-slate-800">
                        <Bug size={20} className="text-blue-600" /> エラーの記録
                    </h3>
                    <p className="text-xs text-slate-500 mt-1">
                        利用者の画面で起きたエラーです（新しい順に最大{MAX_CLIENT_ERRORS}件、90日で消えます）。同じ人・同じ日の同じエラーは1行にまとめます。
                        電波が無いための失敗と、入力の誤りは記録しません。
                    </p>
                </div>
                <button
                    onClick={load}
                    disabled={loading}
                    aria-label="再読み込み"
                    title="再読み込み"
                    className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
                >
                    <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
                </button>
            </div>

            {errors.length === 0 ? (
                <p className="text-sm text-slate-500 py-8 text-center">{loading ? '読み込み中...' : 'エラーの記録はありません。'}</p>
            ) : (
                <ul className="divide-y divide-slate-100">
                    {errors.map((row) => {
                        const { os, browser } = parseUserAgent(row.user_agent);
                        const isOpen = openId === row.id;
                        return (
                            <li key={row.id}>
                                <button
                                    type="button"
                                    aria-expanded={isOpen}
                                    onClick={() => setOpenId(isOpen ? null : row.id)}
                                    className="w-full text-left py-3 px-2 rounded-lg hover:bg-slate-50 transition"
                                >
                                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                                        <span className={`px-2 py-0.5 rounded font-bold ${KIND_STYLE[row.kind] || ''}`}>{CLIENT_ERROR_KIND_LABEL[row.kind] || row.kind}</span>
                                        <span>{new Date(row.last_at).toLocaleString('ja-JP')}</span>
                                        <span className="font-bold text-slate-700">{row.user_name || '（不明）'}</span>
                                        <span>{CLIENT_ERROR_SCREEN_LABEL[row.screen] || row.screen}画面</span>
                                        <span>{os} / {browser}</span>
                                        {row.occurrences > 1 && <span className="font-bold text-red-600">{row.occurrences}回</span>}
                                    </span>
                                    <span className="block mt-1 text-sm font-bold text-slate-800 break-words">{row.context || row.message}</span>
                                    {row.context && <span className="block text-xs text-slate-500 break-words">{row.message}</span>}
                                </button>
                                {isOpen && (
                                    <div className="px-2 pb-3 text-xs text-slate-600 space-y-1">
                                        <div>初回: {new Date(row.first_at).toLocaleString('ja-JP')}　番号: {row.code || '-'}　版: {row.app_version || '-'}</div>
                                        <pre className="bg-slate-50 border border-slate-200 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap break-all">{row.stack || row.message}</pre>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
};

export default ClientErrors;
