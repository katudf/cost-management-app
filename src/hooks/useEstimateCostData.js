import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchCoatingSystems, fetchPaintPackagePrices, fetchPaintProducts } from '../features/paint/supabasePaint';
import { fetchEstimateLaborRate } from './useSystemSettings';
import { groupPriceOptions } from '../estimate-editor/estimateCost';

const EMPTY = { laborRate: null, products: [], systems: [], prices: [] };

/**
 * 見積の材料原価で使うマスタ（人工単価・塗料製品・塗装仕様・仕入単価）。
 * 仕入単価と人工単価は管理者・事務だけが読める（RLS）。エラーは onError に渡す。
 * @param {{ onError: (error: Error) => void }} params onError は useCallback で固定すること
 */
export function useEstimateCostData({ onError }) {
    const [data, setData] = useState(EMPTY);
    const [isLoading, setIsLoading] = useState(true);
    const [failed, setFailed] = useState(false);

    /** 読み直す。読めたら新しい値、失敗したら null を返す */
    const reload = useCallback(async () => {
        setIsLoading(true);
        try {
            const [laborRate, products, systems, prices] = await Promise.all([
                fetchEstimateLaborRate(), fetchPaintProducts(), fetchCoatingSystems(), fetchPaintPackagePrices(),
            ]);
            const next = { laborRate, products, systems, prices };
            setData(next);
            setFailed(false);
            return { ...next, optionsByProduct: groupPriceOptions(prices) };
        } catch (error) {
            setFailed(true);
            onError(error);
            return null;
        } finally {
            setIsLoading(false);
        }
    }, [onError]);

    useEffect(() => { reload(); }, [reload]);

    const productById = useMemo(() => new Map(data.products.map((p) => [p.id, p])), [data.products]);
    const optionsByProduct = useMemo(() => groupPriceOptions(data.prices), [data.prices]);

    return { ...data, productById, optionsByProduct, isLoading, failed, reload };
}
