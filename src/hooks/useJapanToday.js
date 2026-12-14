import { useEffect, useState } from 'react';
import { todayInJapan } from '../utils/resignation';

/**
 * 日本時間の今日の日付（'YYYY-MM-DD'）。画面を開いたまま日付が変わったら新しい日付を返す。
 * 日付で決まる計算（資格の期限など）を useMemo の依存に入れて、日をまたいだら計算し直すために使う。
 * スリープから戻ったときは 1 分を待たずに、画面が見えた時点で確かめる。
 * @returns {string}
 */
export const useJapanToday = () => {
    const [today, setToday] = useState(() => todayInJapan());

    useEffect(() => {
        const check = () => setToday(todayInJapan());
        const intervalId = setInterval(check, 60000);
        const onVisible = () => { if (document.visibilityState === 'visible') check(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            clearInterval(intervalId);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, []);

    return today;
};
