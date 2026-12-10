import React from 'react';
import { Loader2, CheckCircle2, AlertCircle } from 'lucide-react';

// 送信ボタンの上に出す送信状態（未送信／送信済み HH:MM／送信中）。docs/roadmap.md P1-2
// status は utils/workerSubmitStatus.ts の getSubmitStatus の戻り値
const STYLES = {
    saving: 'bg-blue-50 text-blue-800 border-blue-200',
    unsent: 'bg-amber-50 text-amber-900 border-amber-300',
    sent: 'bg-emerald-50 text-emerald-800 border-emerald-200',
};

const SubmitStatusBadge = ({ status }) => {
    if (!status || status.kind === 'none') return null;
    const Icon = status.kind === 'saving' ? Loader2 : status.kind === 'sent' ? CheckCircle2 : AlertCircle;
    return (
        <div
            role="status"
            aria-live="polite"
            data-testid="submit-status"
            data-status={status.kind}
            className={`self-center flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-sm font-bold shadow-sm ${STYLES[status.kind]}`}
        >
            <Icon size={16} aria-hidden="true" className={status.kind === 'saving' ? 'animate-spin' : ''} />
            {status.label}
        </div>
    );
};

export default SubmitStatusBadge;
