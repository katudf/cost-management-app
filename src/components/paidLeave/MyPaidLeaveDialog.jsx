import React, { useEffect } from 'react';
import { X, CalendarCheck } from 'lucide-react';
import MyPaidLeave from './MyPaidLeave';

/**
 * 「自分の有給」を全画面（スマホ）／中央のパネル（PC）で開く。作業員画面・管理者画面の共通。
 * 作業員画面の代理入力中は readOnly: 中身はログイン中の担当者本人の有給なので、誰の有給かを出し、見るだけにする
 * （代理先の作業員の有給と取り違えて、担当者本人の申請・承認をしないように）
 * @param {{ onClose: () => void, readOnly?: boolean, ownerName?: string|null }} props
 */
export default function MyPaidLeaveDialog({ onClose, readOnly = false, ownerName = null }) {
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-stretch sm:items-center justify-center sm:p-4" role="dialog" aria-modal="true" aria-label="自分の有給">
            <div className="w-full sm:max-w-lg bg-slate-50 sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[90vh]">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-white sm:rounded-t-2xl">
                    <h2 className="font-bold text-slate-800 flex items-center gap-2"><CalendarCheck size={20} className="text-blue-600" /> {ownerName ? `${ownerName} さんの有給` : '自分の有給'}</h2>
                    <button type="button" onClick={onClose} aria-label="閉じる" title="閉じる" className="p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100">
                        <X size={18} />
                    </button>
                </div>
                <div className="overflow-y-auto p-4 space-y-4">
                    {readOnly && (
                        <p role="status" className="text-sm font-bold text-amber-950 bg-amber-100 border border-amber-300 rounded-lg p-3">
                            代理入力中です。ここに出ているのは、ログイン中の担当者{ownerName ? `（${ownerName} さん）` : ''}本人の有給で、代理で入力している作業員の有給ではありません。
                            代理入力中は見るだけで、申請・取り下げ・取り消し・承認はできません。
                            <span className="block mt-1 font-normal text-amber-900">作業員の有給は、日報の「この日の休み」から入れてください。自分の申請・承認は、入力する作業員を自分に戻すか、管理者画面の「自分の有給」から行えます。</span>
                        </p>
                    )}
                    <MyPaidLeave readOnly={readOnly} />
                </div>
            </div>
        </div>
    );
}
