import { useCallback, useEffect, useRef, useState } from 'react';

// ドラッグ中、ポインタが画面の上端／下端に近いほど速く自動スクロールする。
const EDGE_SCROLL_ZONE = 90;      // 端からこの範囲(px)に入るとスクロール開始
const EDGE_SCROLL_MAX_SPEED = 18; // 端に密着したときの最大速度(px/frame)

// タイル要素からタスクidを引く（ポインタ座標のヒットテスト用）
const findTaskIdAtPoint = (clientX, clientY) => {
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) return null;
    const tile = el.closest('[data-task-tile-id]');
    return tile ? tile.getAttribute('data-task-tile-id') : null;
};

/**
 * 作業員画面: 作業項目のタイルを、作業名の長押し＋ドラッグで並び替える。
 * タイルの要素に `data-task-tile-id`、つまむ所の onPointerDown に handleTaskHandlePointerDown を付けて使う。
 * @param {(fromId: string|number, toId: string|number) => void} reorderTasks fromId を toId の位置へ動かす
 */
export function useTaskDragReorder(reorderTasks) {
    // ドラッグ状態（作業項目タイルの長押し並び替え用）
    const [draggingTaskId, setDraggingTaskId] = useState(null);
    const [dragOverTaskId, setDragOverTaskId] = useState(null);
    // window に着脱するリスナーやタイマーを保持する。関数の同一性を固定するため ref に集約する。
    const dragRef = useRef({
        active: false,
        fromId: null,
        longPressTimer: null,
        startX: 0,
        startY: 0,
        overId: null,
        onMove: null,
        onUp: null,
        // 端部オートスクロール用
        pointerX: 0,        // 直近のポインタ座標（clientX / clientY）
        pointerY: 0,
        scrollRaf: null,    // requestAnimationFrame のハンドル
        scrollSpeed: 0,     // 現在のスクロール速度（px/frame）。正=下方向、負=上方向
    });

    const stopEdgeScroll = useCallback(() => {
        const st = dragRef.current;
        if (st.scrollRaf != null) {
            cancelAnimationFrame(st.scrollRaf);
            st.scrollRaf = null;
        }
        st.scrollSpeed = 0;
    }, []);

    // 現在のポインタ Y 座標から上端／下端への接近度合いを求め、必要ならスクロールループを回す。
    const updateEdgeScroll = useCallback(() => {
        const st = dragRef.current;
        const vh = window.innerHeight;
        const y = st.pointerY;
        let speed = 0;
        if (y < EDGE_SCROLL_ZONE) {
            // 端に近いほど ratio が 1 に近づく → 速く上スクロール
            const ratio = (EDGE_SCROLL_ZONE - y) / EDGE_SCROLL_ZONE;
            speed = -Math.ceil(ratio * EDGE_SCROLL_MAX_SPEED);
        } else if (y > vh - EDGE_SCROLL_ZONE) {
            const ratio = (y - (vh - EDGE_SCROLL_ZONE)) / EDGE_SCROLL_ZONE;
            speed = Math.ceil(ratio * EDGE_SCROLL_MAX_SPEED);
        }
        st.scrollSpeed = speed;

        if (speed !== 0 && st.scrollRaf == null) {
            const step = () => {
                const s = dragRef.current;
                if (!s.active || s.scrollSpeed === 0) {
                    s.scrollRaf = null;
                    return;
                }
                const before = window.scrollY;
                window.scrollBy(0, s.scrollSpeed);
                // これ以上スクロールできない（先頭／末尾に到達）なら停止
                if (window.scrollY === before) {
                    s.scrollRaf = null;
                    s.scrollSpeed = 0;
                    return;
                }
                // スクロールで下敷きのタイルが変わるのでドロップ先を再判定
                const overId = findTaskIdAtPoint(s.pointerX, s.pointerY);
                const nextOver = overId && overId !== String(s.fromId) ? overId : null;
                if (nextOver !== s.overId) {
                    s.overId = nextOver;
                    setDragOverTaskId(nextOver);
                }
                s.scrollRaf = requestAnimationFrame(step);
            };
            st.scrollRaf = requestAnimationFrame(step);
        }
    }, []);

    // 最新の reorderTasks を ref 経由で参照できるようにする（リスナー内から呼ぶため）
    const reorderTasksRef = useRef(reorderTasks);
    useEffect(() => { reorderTasksRef.current = reorderTasks; }, [reorderTasks]);

    const teardownDragListeners = useCallback(() => {
        const st = dragRef.current;
        if (st.longPressTimer) { clearTimeout(st.longPressTimer); st.longPressTimer = null; }
        if (st.onMove) { window.removeEventListener('pointermove', st.onMove); st.onMove = null; }
        if (st.onUp) {
            window.removeEventListener('pointerup', st.onUp);
            window.removeEventListener('pointercancel', st.onUp);
            st.onUp = null;
        }
        stopEdgeScroll();
    }, [stopEdgeScroll]);

    // アンマウント時にリスナーを確実に外す
    useEffect(() => teardownDragListeners, [teardownDragListeners]);

    const handleTaskHandlePointerDown = (e, taskId) => {
        // 主ボタン（タッチ / 左クリック）のみ
        if (e.button != null && e.button !== 0) return;
        teardownDragListeners();
        const st = dragRef.current;
        st.active = false;
        st.fromId = taskId;
        st.startX = e.clientX;
        st.startY = e.clientY;
        st.pointerX = e.clientX;
        st.pointerY = e.clientY;
        st.overId = null;

        const onMove = (ev) => {
            const s = dragRef.current;
            if (!s.active) {
                // 長押し確定前に大きく動いたらスクロール意図とみなしてキャンセル
                if (Math.abs(ev.clientX - s.startX) > 10 || Math.abs(ev.clientY - s.startY) > 10) {
                    teardownDragListeners();
                }
                return;
            }
            ev.preventDefault();
            s.pointerX = ev.clientX;
            s.pointerY = ev.clientY;
            const overId = findTaskIdAtPoint(ev.clientX, ev.clientY);
            const next = overId && overId !== String(s.fromId) ? overId : null;
            if (next !== s.overId) {
                s.overId = next;
                setDragOverTaskId(next);
            }
            // 上端／下端に近ければ自動スクロール（接近度合いで速度を段階変化）
            updateEdgeScroll();
        };
        const onUp = () => {
            const s = dragRef.current;
            const wasActive = s.active;
            const fromId = s.fromId;
            const overId = s.overId;
            teardownDragListeners();
            s.active = false;
            s.fromId = null;
            s.overId = null;
            setDraggingTaskId(null);
            setDragOverTaskId(null);
            if (wasActive && fromId != null && overId != null) {
                reorderTasksRef.current(fromId, overId);
            }
        };

        st.onMove = onMove;
        st.onUp = onUp;
        window.addEventListener('pointermove', onMove, { passive: false });
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);

        // 250ms 長押しでドラッグ開始
        st.longPressTimer = setTimeout(() => {
            const s = dragRef.current;
            s.longPressTimer = null;
            s.active = true;
            setDraggingTaskId(String(taskId));
            if (navigator.vibrate) { try { navigator.vibrate(15); } catch { /* noop */ } }
        }, 250);
    };

    return { draggingTaskId, dragOverTaskId, handleTaskHandlePointerDown };
}
