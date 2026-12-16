import React, { useEffect } from 'react';
import { X, CalendarCheck } from 'lucide-react';
import MyLeave from './MyLeave';

/**
 * 「自分の休み」を全画面（スマホ）／中央のパネル（PC）で開く。作業員画面・管理者画面の共通（docs/specs/paid-leave.md §11）。
 * 作業員画面の代理入力中（proxy）は、代理先の作業員の休みを開き、その人の分として入れる（G3）。
 * @param {object} props
 * @param {() => void} props.onClose
 * @param {{ id: number, name: string }|null} [props.worker] 休みを入れる作業員（省略するとログイン中の本人）
 * @param {boolean} [props.proxy] 代理入力中
 * @param {boolean} [props.unrestricted] 事務・管理者（日付と承認済みの変更を制限しない）
 * @param {string|null} [props.initialDate] 最初に開く日
 * @param {() => void} [props.onChanged] 休みを保存したあと
 */
export default function MyLeaveDialog({ onClose, worker = null, proxy = false, unrestricted = false, initialDate = null, onChanged }) {
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const title = proxy && worker?.name ? `${worker.name} さんの休み` : '自分の休み';

    return (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-stretch sm:items-center justify-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
            <div className="w-full sm:max-w-lg bg-slate-50 sm:rounded-2xl shadow-xl flex flex-col max-h-full sm:max-h-[90vh]">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-white sm:rounded-t-2xl">
                    <h2 className="font-bold text-slate-800 flex items-center gap-2"><CalendarCheck size={20} className="text-blue-600" /> {title}</h2>
                    <button type="button" onClick={onClose} aria-label="閉じる" title="閉じる" className="p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100">
                        <X size={18} />
                    </button>
                </div>
                <div className="overflow-y-auto p-4 space-y-4">
                    {proxy && (
                        <p role="status" className="text-sm font-bold text-amber-950 bg-amber-100 border border-amber-300 rounded-lg p-3">
                            代理入力中です。{worker?.name ? `${worker.name} さん` : '代理先の作業員'}の休みを入れています。
                            <span className="block mt-1 font-normal text-amber-900">自分の休みや承認は、入力する作業員を自分に戻すか、管理者画面の「自分の休み」から行えます。</span>
                        </p>
                    )}
                    <MyLeave worker={worker} proxy={proxy} unrestricted={unrestricted} initialDate={initialDate} onChanged={onChanged} />
                </div>
            </div>
        </div>
    );
}
