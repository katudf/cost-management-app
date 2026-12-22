import React, { useEffect, useRef, useState } from 'react';

const FOCUSABLE = [
    'button:not([disabled])', '[href]', 'input:not([disabled])', 'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(', ');

// 重なって開いているダイアログ。Esc で閉じるのはいちばん上だけにする
const openModals = [];

/**
 * ダイアログの土台。見た目は className で決め、キーボードの動きだけをそろえる。
 * - 開いたら autoFocus の欄・initialFocusRef・ダイアログ自身の順でフォーカスし、閉じたら元の場所へ戻す
 * - Tab はダイアログの中だけを回る
 * - Esc と背景のクリックで onClose を呼ぶ。Esc はいちばん上のダイアログだけに効く
 *
 * 開いている間だけ描画すること（`{open && <Modal …>}`）。
 * @param {object} props
 * @param {() => void} [props.onClose]
 * @param {string} [props.label] 見出しの要素が無いときの名前（あるときは labelledBy）
 * @param {string} [props.labelledBy]
 * @param {string} [props.describedBy]
 * @param {React.RefObject<HTMLElement>} [props.initialFocusRef]
 * @param {boolean} [props.closeOnBackdrop] 入力のあるダイアログでは false にする。保存中など閉じさせないときは onClose を渡さない
 */
export default function Modal({
    onClose, label, labelledBy, describedBy, initialFocusRef, closeOnBackdrop = true,
    overlayClassName = 'fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200',
    className = '', children,
}) {
    const dialogRef = useRef(null);
    // 開く前にフォーカスのあった場所。描画のときに覚える（effect の中では、autoFocus の欄がすでに受け取っている）
    const [previous] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
    const onCloseRef = useRef(onClose);
    useEffect(() => { onCloseRef.current = onClose; });
    // 入力欄から背景までなぞって指を離したときに閉じないよう、押した場所も背景だったかを覚える
    const pressedBackdropRef = useRef(false);

    useEffect(() => {
        const token = {};
        openModals.push(token);
        // autoFocus の欄があれば、それを優先する
        if (!dialogRef.current?.contains(document.activeElement)) (initialFocusRef?.current ?? dialogRef.current)?.focus();

        const handleKeyDown = (e) => {
            // 日本語入力の変換を取り消す Esc では閉じない
            if (e.key !== 'Escape' || e.isComposing || openModals[openModals.length - 1] !== token) return;
            e.preventDefault();
            // 下に開いている画面の Esc（全画面表示を閉じるなど）まで効かせない
            e.stopPropagation();
            onCloseRef.current?.();
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => {
            window.removeEventListener('keydown', handleKeyDown, true);
            openModals.splice(openModals.indexOf(token), 1);
            // 閉じたあとの処理が別の場所へフォーカスを移していたら、そちらを優先する
            const nothingFocused = !document.activeElement || document.activeElement === document.body;
            if (nothingFocused && previous instanceof HTMLElement && previous.isConnected) previous.focus();
        };
    }, [initialFocusRef, previous]);

    const handleTrapKeyDown = (e) => {
        if (e.key !== 'Tab') return;
        e.stopPropagation(); // ダイアログの中から開いたダイアログの Tab を、下のダイアログに渡さない
        const focusable = [...(dialogRef.current?.querySelectorAll(FOCUSABLE) ?? [])];
        if (focusable.length === 0) { e.preventDefault(); return; }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement;
        if (e.shiftKey && (current === first || current === dialogRef.current)) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && current === last) {
            e.preventDefault();
            first.focus();
        }
    };

    return (
        // 背景のクリックは補助の閉じ方。キーボードでは Esc で閉じられる
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div
            className={overlayClassName}
            onMouseDown={(e) => { pressedBackdropRef.current = e.target === e.currentTarget; }}
            onClick={(e) => {
                if (closeOnBackdrop && pressedBackdropRef.current && e.target === e.currentTarget) onClose?.();
            }}
        >
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */}
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={labelledBy ? undefined : label}
                aria-labelledby={labelledBy}
                aria-describedby={describedBy}
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={handleTrapKeyDown}
                className={`outline-none ${className}`}
            >
                {children}
            </div>
        </div>
    );
}
