import { useEffect, useRef, useState } from 'react';

/**
 * 電波があるか。変わったら描画し直す。
 * @param {object} params
 * @param {boolean} params.enabled 監視するか（作業員画面はログインしてから監視する）
 * @param {() => void} params.onOnline 電波が戻ったときに呼ぶ（最新の描画の関数を呼ぶ）
 * @returns {boolean}
 */
export function useOnlineStatus({ enabled, onOnline }) {
    const [isOnline, setIsOnline] = useState(navigator.onLine);
    const onOnlineRef = useRef(onOnline);
    useEffect(() => { onOnlineRef.current = onOnline; });

    useEffect(() => {
        if (!enabled) return undefined;
        const handleOnline = () => {
            setIsOnline(true);
            onOnlineRef.current?.();
        };
        const handleOffline = () => setIsOnline(false);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, [enabled]);

    return isOnline;
}
