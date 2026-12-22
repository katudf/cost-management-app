import React from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';

const pad = (n) => String(n).padStart(2, '0');

/**
 * 保存ボタンの横に出す保存状態（保存中／保存していない変更がある／保存しました HH:MM）。
 * 何も変えていない・まだ保存していないときは何も出さない。
 * 作業員の日報は「送信」なので SubmitStatusBadge を使う。
 * @param {object} props
 * @param {boolean} props.isSaving
 * @param {boolean} props.isDirty 保存していない変更があるか
 * @param {Date|null} [props.savedAt] この画面で最後に保存できた時刻
 */
export default function SaveStatus({ isSaving, isDirty, savedAt = null }) {
    let view = null;
    if (isSaving) view = { kind: 'saving', text: '保存中…', color: 'text-blue-700', Icon: Loader2 };
    else if (isDirty) view = { kind: 'dirty', text: '保存していない変更があります', color: 'text-amber-700', Icon: AlertCircle };
    else if (savedAt) view = { kind: 'saved', text: `保存しました ${savedAt.getHours()}:${pad(savedAt.getMinutes())}`, color: 'text-green-700', Icon: CheckCircle2 };
    return (
        // 読み上げのため、中身が無いときも枠だけは置いておく
        <span role="status" data-testid="save-status" data-status={view?.kind ?? 'none'} className={`text-sm font-bold ${view?.color ?? ''}`}>
            {view && (
                <span className="flex items-center gap-1">
                    <view.Icon size={16} aria-hidden="true" className={isSaving ? 'animate-spin' : ''} /> {view.text}
                </span>
            )}
        </span>
    );
}
