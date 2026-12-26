import React, { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { fetchOrderedEstimateSubtotals } from '../../supabaseEstimates';
import { truncateYen } from '../../utils/yenRounding';
import { useConfirm } from '../ConfirmProvider';
import { useToast } from '../Toast';
import { errorReason } from '../../utils/errorMessage';

/**
 * 契約金額（税抜）の入力欄。受注した見積の税抜合計を入れることもできる。
 * 現場ごとに作り直すこと（呼び出し側で key={project.id} を付ける）。
 * @param {{project: object, saveProjectField: (id: number, field: string, value: any, label?: string) => Promise<boolean|undefined>}} props
 */
export default function ContractAmountField({ project, saveProjectField }) {
    const { confirm } = useConfirm();
    const { showToast } = useToast();
    // 入力中の文字。null のときは保存されている値を出す（保存に失敗したときも元の値に戻る）
    const [draft, setDraft] = useState(null);
    const [isLoadingEstimate, setIsLoadingEstimate] = useState(false);
    const saved = project.contract_amount ?? null;

    const save = (value) => saveProjectField(project.id, 'contract_amount', value, '契約金額の保存');

    const handleBlur = async () => {
        if (draft === null) return;
        const next = draft.trim() === '' ? null : truncateYen(draft);
        if (next !== null && next < 0) {
            showToast('契約金額は 0 以上で入力してください', 'error');
        } else if (next !== saved) {
            await save(next);
        }
        setDraft(null);
    };

    const fillFromEstimates = async () => {
        setIsLoadingEstimate(true);
        try {
            const estimates = await fetchOrderedEstimateSubtotals(project.id);
            if (estimates.length === 0) {
                showToast('この現場に紐付いた「受注」の見積がありません', 'warning');
                return;
            }
            const total = estimates.reduce((sum, e) => sum + e.subtotal, 0);
            const lines = estimates.map(e => `・${e.title || '無題'}: ¥${e.subtotal.toLocaleString()}`).join('\n');
            const ok = await confirm({
                title: '見積から契約金額を入れる',
                message: `受注した見積の税抜合計を契約金額に入れます。\n${lines}\n\n契約金額: ¥${total.toLocaleString()}`
                    + (saved !== null && saved !== total ? `\n（今の ¥${saved.toLocaleString()} を置き換えます）` : '')
                    + '\n\n値引きなどで実際の契約と違うときは、入れたあとに直してください。',
                confirmText: '入れる',
                variant: 'primary',
            });
            if (!ok) return;
            setDraft(null);
            await save(total);
        } catch (e) {
            console.error('受注見積の取得エラー:', e);
            showToast('見積の金額を取得できませんでした: ' + errorReason(e), 'error');
        } finally {
            setIsLoadingEstimate(false);
        }
    };

    return (
        <div className="mb-4">
            <label htmlFor="contract-amount-input" className="text-xs font-bold text-blue-600 block mb-2 uppercase">契約金額（税抜・円）</label>
            <div className="flex flex-col sm:flex-row gap-2">
                <input
                    id="contract-amount-input"
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    value={draft ?? (saved ?? '')}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={handleBlur}
                    placeholder="未入力"
                    aria-describedby="contract-amount-help"
                    className="flex-1 min-w-0 bg-white p-2 rounded-lg border-2 border-blue-200 font-bold outline-none focus:border-blue-500"
                />
                <button
                    type="button"
                    onClick={fillFromEstimates}
                    disabled={isLoadingEstimate}
                    className="shrink-0 bg-white text-blue-700 border-2 border-blue-200 px-4 py-2 rounded-lg text-sm font-bold flex items-center justify-center gap-2 hover:bg-blue-50 disabled:opacity-50 transition"
                >
                    {isLoadingEstimate ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />} 受注した見積から入れる
                </button>
            </div>
            <p id="contract-amount-help" className="text-xs text-slate-500 mt-1">
                {saved !== null && `¥${saved.toLocaleString()}。`}管理シートの粗利に使います。管理者と事務だけに表示します。
            </p>
        </div>
    );
}
