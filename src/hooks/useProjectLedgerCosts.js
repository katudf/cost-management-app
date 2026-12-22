import { useEffect, useState } from 'react';
import { fetchProjectLedgerCostRows } from './useSupplierLedger';
import { summarizeLedgerCosts } from '../utils/grossProfit';

/**
 * 現場に紐付いた仕入先台帳の仕入の合計（粗利の原価に使う）。
 * 読み込み中は ledger が null。失敗したら error を返す（0 円として粗利を出さないように、呼び出し側で分ける）。
 * @param {number|string|undefined} projectId
 * @returns {{ledger: ReturnType<typeof summarizeLedgerCosts>|null, error: Error|null}}
 */
export function useProjectLedgerCosts(projectId) {
    const [state, setState] = useState({ projectId: null, ledger: null, error: null });

    useEffect(() => {
        if (typeof projectId !== 'number') return undefined;
        let active = true;
        setState({ projectId, ledger: null, error: null });
        fetchProjectLedgerCostRows(projectId)
            .then(rows => { if (active) setState({ projectId, ledger: summarizeLedgerCosts(rows), error: null }); })
            .catch(error => {
                console.error('仕入先台帳の集計エラー:', error);
                if (active) setState({ projectId, ledger: null, error });
            });
        return () => { active = false; };
    }, [projectId]);

    // 現場を切り替えた直後に、前の現場の金額を出さない
    return state.projectId === projectId ? state : { ledger: null, error: null };
}
