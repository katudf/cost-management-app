import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 要素の高さ（px）を追いかける。
 * 返す ref は callback ref なので、条件付きで出し入れする要素にもそのまま付けられる。
 * 要素が無いあいだの高さは 0。
 *
 * 例: 画面の下に固定した送信欄の高さだけ、本文の下を空ける
 *   const [footerRef, footerHeight] = useElementHeight();
 *   <div style={{ paddingBottom: footerHeight }}>…</div>
 *   {show && <div ref={footerRef} className="fixed bottom-0">…</div>}
 */
export const useElementHeight = () => {
    const [height, setHeight] = useState(0);
    const observerRef = useRef(null);

    const ref = useCallback((el) => {
        observerRef.current?.disconnect();
        observerRef.current = null;
        if (!el) {
            setHeight(0);
            return;
        }
        const measure = () => setHeight(el.getBoundingClientRect().height);
        measure();
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(measure);
            observer.observe(el);
            observerRef.current = observer;
        }
    }, []);

    useEffect(() => () => observerRef.current?.disconnect(), []);

    return [ref, height];
};

export default useElementHeight;
