import React, { useEffect } from 'react';
import { X, CalendarCheck } from 'lucide-react';
import MyPaidLeave from './MyPaidLeave';

/** 「自分の有給」を全画面（スマホ）／中央のパネル（PC）で開く。作業員画面・管理者画面の共通 */
export default function MyPaidLeaveDialog({ onClose }) {
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-stretch sm:items-center justify-center sm:p-4" role="dialog" aria-modal="true" aria-label="自分の有給">
            <div className="w-full sm:max-w-lg bg-slate-50 sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[90vh]">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-white sm:rounded-t-2xl">
                    <h2 className="font-bold text-slate-800 flex items-center gap-2"><CalendarCheck size={20} className="text-blue-600" /> 自分の有給</h2>
                    <button type="button" onClick={onClose} aria-label="閉じる" title="閉じる" className="p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100">
                        <X size={18} />
                    </button>
                </div>
                <div className="overflow-y-auto p-4">
                    <MyPaidLeave />
                </div>
            </div>
        </div>
    );
}
