import React, { useEffect, useState } from 'react';
import { X, FileText, Loader2 } from 'lucide-react';
import { useToast } from '../Toast';
import { todayInJapan } from '../../utils/resignation';
import { formatLeaveRange } from '../../utils/leaveScreenUtils';
import { openPdfPreviewWindow, showPdfPreviewError } from '../../utils/pdfPreviewWindow';
import { exportLeaveForms } from './leaveFormExport';

/**
 * 申請書を 1 枚出す前の小さな画面（docs/specs/paid-leave.md §13 R7）。
 * 申請日の初めの値は申請を入れた日。変えた日はこの PDF にだけ使う（申請の記録は変えない）。
 * @param {object} props
 * @param {Array} props.unit 1 枚分の申請（leaveFormUnits / leaveFormUnitOf。承認の流れ steps つき）
 * @param {() => void} props.onClose
 */
export default function LeaveFormDialog({ unit, onClose }) {
    const { showToast } = useToast();
    const createdOn = unit.map(r => r.created_at).filter(Boolean).sort()[0];
    const defaultDate = createdOn ? todayInJapan(new Date(createdOn)) : todayInJapan();
    const [appliedOn, setAppliedOn] = useState(defaultDate);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        // 下の「自分の休み」の画面も Esc で閉じるので、先に受けて止める（この画面だけを閉じる）
        const onKey = (e) => {
            if (e.key !== 'Escape') return;
            e.stopImmediatePropagation();
            if (!busy) onClose();
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [onClose, busy]);

    const handleExport = async () => {
        if (busy || !appliedOn) return;
        setBusy(true);
        // クリック直後に窓を確保してから PDF の部品を読み込む（ポップアップブロック回避）
        const previewWindow = openPdfPreviewWindow('申請書を生成中...');
        try {
            await exportLeaveForms([unit], { appliedOn }, previewWindow);
            onClose();
        } catch (error) {
            console.error('申請書の出力エラー:', error);
            showPdfPreviewError(previewWindow, error?.message || '');
            showToast(error?.message || '申請書を出せませんでした', 'error');
        } finally {
            setBusy(false);
        }
    };

    const first = unit[0];
    const last = unit[unit.length - 1];

    return (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="有給の申請書">
            <div className="w-full max-w-sm bg-white rounded-2xl shadow-xl">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
                    <h2 className="font-bold text-slate-800 flex items-center gap-2"><FileText size={18} className="text-blue-600" /> 有給の申請書</h2>
                    <button type="button" onClick={onClose} disabled={busy} aria-label="閉じる" title="閉じる"
                        className="p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                        <X size={18} />
                    </button>
                </div>
                <div className="p-4 space-y-3">
                    <p className="text-sm font-bold text-slate-700">{formatLeaveRange(first.leave_date, last.leave_date)} の有給</p>
                    <label className="block">
                        <span className="text-xs font-bold text-slate-500">申請日（申請書に印字する日）</span>
                        <input type="date" value={appliedOn} onChange={(e) => setAppliedOn(e.target.value)}
                            className="mt-1 w-full h-10 border-2 border-slate-200 rounded-lg px-2 font-bold text-slate-700 outline-none focus:border-blue-500" />
                    </label>
                    <p className="text-[11px] text-slate-500 leading-snug">
                        初めは申請を入れた日（{defaultDate}）です。変えた日はこの申請書にだけ使い、申請の記録は変わりません。
                    </p>
                    <button type="button" onClick={handleExport} disabled={busy || !appliedOn}
                        className="w-full h-11 rounded-xl font-bold text-sm text-white bg-blue-600 disabled:bg-slate-200 disabled:text-slate-400 flex items-center justify-center gap-2">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText size={16} />} PDF を出す
                    </button>
                </div>
            </div>
        </div>
    );
}
