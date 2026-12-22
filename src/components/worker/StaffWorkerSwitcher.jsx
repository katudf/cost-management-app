import React from 'react';
import { UserCog } from 'lucide-react';

/**
 * 担当者が入力する作業員を切り替える帯。本人以外を選んでいるときは代理入力の帯として目立たせる。
 */
export default function StaffWorkerSwitcher({ worker, workers, isProxyMode, disabled, onSwitch }) {
    return (
        <div className={`text-sm font-bold px-3 py-1.5 flex items-center justify-center gap-2 ${isProxyMode ? 'bg-amber-400 text-amber-950' : 'bg-slate-200 text-slate-700'}`}>
            <UserCog size={16} aria-hidden="true" />
            <span role="status">{isProxyMode ? '代理入力中：' : '入力する作業員：'}</span>
            <select
                value={String(worker.id)}
                onChange={(e) => onSwitch(e.target.value)}
                disabled={disabled}
                aria-label="入力する作業員"
                title="入力する作業員を切り替える"
                className="bg-white/90 border border-black/10 rounded-md px-2 py-0.5 font-bold text-sm max-w-[60vw]"
            >
                {!workers.some(w => String(w.id) === String(worker.id)) && (
                    <option value={String(worker.id)}>{worker.name}</option>
                )}
                {workers.map(w => <option key={w.id} value={String(w.id)}>{w.name}</option>)}
            </select>
            {isProxyMode && <span>さん</span>}
        </div>
    );
}
