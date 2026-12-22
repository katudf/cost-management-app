import React from 'react';
import { Loader2, Save } from 'lucide-react';
import SubmitStatusBadge from './SubmitStatusBadge';

/**
 * 画面の下に固定した送信欄。footerRef は高さを測るために受け取る（本文の下をその分空ける）。
 */
export default function SubmitFooter({ footerRef, message, status, isSaving, siteHours, siteNinku, otherHours, dailyHours, onSubmit }) {
    return (
        <div ref={footerRef} className="fixed bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-slate-100 via-slate-100/90 to-transparent pointer-events-none z-40">
            <div className="max-w-lg mx-auto flex flex-col gap-2 pointer-events-auto">
                {message && <div className="bg-green-600 text-white text-sm font-bold p-3 rounded-xl text-center shadow-lg">{message}</div>}
                <SubmitStatusBadge status={status} />
                <button onClick={onSubmit} disabled={isSaving}
                    className="w-full bg-blue-600 text-white py-4 rounded-xl shadow-xl shadow-blue-600/20 active:bg-blue-700 transition flex flex-col justify-center items-center gap-1 disabled:opacity-70">
                    <div className="flex items-center gap-2 font-black text-lg">
                        {isSaving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />} {isSaving ? '送信中…' : '実績を送信'}
                    </div>
                    <div className="text-blue-200 text-sm font-bold flex items-center gap-1 flex-wrap justify-center">
                        この現場: <span className="text-white text-lg">{siteHours.toFixed(1)}</span> h
                        <span className="text-blue-300 mx-0.5">({siteNinku}人工)</span>
                        {otherHours > 0 && (
                            <><span className="mx-1 text-blue-300">│</span>本日合計: <span className="text-yellow-300 text-lg">{dailyHours.toFixed(1)}</span> h</>
                        )}
                    </div>
                </button>
            </div>
        </div>
    );
}
