import React from 'react';
import { AlertCircle } from 'lucide-react';
import { draftKeyOf, isSameDraftTarget } from '../../utils/draftQueueUtils';
import { undeliveredReportsLabel } from '../../utils/workerSubmitStatus';

/**
 * 会社に届いていない日報（端末に残っている下書き）の一覧。
 */
export default function DraftQueueBanner({ drafts, projects, worker, selectedProjectId, selectedDate, disabled, onRestore, onDiscard }) {
    return (
        <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 mb-4 shadow-sm" role="region" aria-label="会社に届いていない日報">
            <div className="flex items-center gap-2 text-orange-700 font-bold mb-2 text-sm">
                <AlertCircle size={18} aria-hidden="true" /> {undeliveredReportsLabel(drafts.length)}
            </div>
            <div className="space-y-2">
                {drafts.map((draft) => {
                    const projectName = projects.find(p => String(p.id) === String(draft.selectedProjectId))?.name || '（現場名不明）';
                    return (
                        <div key={draftKeyOf(draft)} className="bg-white/60 rounded-lg p-2">
                            <p className="text-xs text-orange-600 mb-2 font-medium">
                                {projectName}（{draft.selectedDate}）<br />
                                {draft.isAutoSaved ?
                                    (isSameDraftTarget(draft, selectedProjectId, selectedDate, worker?.name, worker?.id)
                                        ? `${new Date(draft.timestamp).toLocaleString('ja-JP')} に自動保存した、送信前の入力があります（いまの入力欄には出ていません）。続けるときは復元してください。`
                                        : `${new Date(draft.timestamp).toLocaleString('ja-JP')} に入力中のデータが自動保存されています。`) :
                                    `${new Date(draft.timestamp).toLocaleString('ja-JP')} に通信エラーで保存されたデータがあります。復元して再送信してください。`}
                            </p>
                            <div className="flex gap-2">
                                <button onClick={() => onRestore(draft)} disabled={disabled} className="flex-1 bg-orange-500 hover:bg-orange-600 text-white font-bold py-2 rounded-lg text-xs transition shadow-sm">
                                    開いて送る
                                </button>
                                <button onClick={() => onDiscard(draft)} className="px-3 bg-white text-orange-500 border border-orange-200 hover:bg-orange-100 font-bold py-2 rounded-lg text-xs transition">
                                    破棄
                                </button>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
