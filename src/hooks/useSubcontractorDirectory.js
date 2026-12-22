import { useEffect, useState } from 'react';
import { fetchWithCache } from '../utils/offlineCache';
import { fetchSubcontractorDirectoryResult } from './useDailyReport';

/**
 * 作業員画面: 下請け会社マスタを読み込む（ログイン後。ビューが無い・空のときは空で、手入力のまま）。
 * @param {object | null} worker ログイン中の作業員
 * @returns {{ id: number, name: string }[]}
 */
export function useSubcontractorDirectory(worker) {
    const [directory, setDirectory] = useState([]);

    useEffect(() => {
        if (!worker) return undefined;
        let active = true;
        (async () => {
            const { data, error } = await fetchWithCache('subcontractor-directory', () => fetchSubcontractorDirectoryResult());
            if (active && !error) setDirectory(data || []);
        })();
        return () => { active = false; };
    }, [worker]);

    return directory;
}
