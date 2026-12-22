import React, { useEffect, useId, useRef, useState } from 'react';
import { Loader2, Menu } from 'lucide-react';

/**
 * 作業員画面のヘッダーの「メニュー」。たまに使う操作をまとめる（docs/roadmap.md P2-4 / F-5）。
 * 外側を押す・Esc・項目を選ぶ で閉じる。↑↓ で項目を移動できる。
 * @param {{ buttonClass: string, items: Array<{ key: string, label: string, hint?: string, icon: React.ComponentType<{size?: number}>, onSelect: () => void, busy?: boolean, danger?: boolean }> }} props
 */
export default function HeaderMenu({ buttonClass, items }) {
    const [isOpen, setIsOpen] = useState(false);
    const rootRef = useRef(null);
    const buttonRef = useRef(null);
    const menuId = useId();
    const isBusy = items.some(i => i.busy);

    const menuItems = () => [...(rootRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') ?? [])];
    const close = ({ returnFocus = false } = {}) => {
        setIsOpen(false);
        if (returnFocus) buttonRef.current?.focus();
    };

    useEffect(() => {
        if (isOpen) menuItems()[0]?.focus();
    }, [isOpen]);

    const handleKeyDown = (e) => {
        if (!isOpen) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            close({ returnFocus: true });
        } else if (e.key === 'Tab') {
            close();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const list = menuItems();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            const index = list.indexOf(document.activeElement);
            list[(index + step + list.length) % list.length]?.focus();
        }
    };

    return (
        <div ref={rootRef} className="relative" onKeyDown={handleKeyDown} role="presentation">
            <button
                ref={buttonRef}
                type="button"
                onClick={() => setIsOpen(open => !open)}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                aria-controls={isOpen ? menuId : undefined}
                className={buttonClass}
            >
                {isBusy ? <Loader2 size={20} className="animate-spin" aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
                <span>メニュー</span>
            </button>
            {/* 開いている間は画面全体に透明な幕を敷く。閉じるつもりで押したときに、下の「実績を送信」などが動かないように */}
            {isOpen && <div className="fixed inset-0 z-[5]" data-testid="menu-backdrop" aria-hidden="true" onClick={() => close()} />}
            {isOpen && (
                <div id={menuId} role="menu" aria-label="メニュー"
                    className="absolute z-10 right-0 top-full mt-2 w-64 max-w-[calc(100vw-1.5rem)] bg-white text-slate-800 max-h-[calc(100dvh-5rem)] rounded-xl shadow-xl border border-slate-200 overflow-y-auto py-1">
                    {items.map(({ key, label, hint, icon: Icon, onSelect, busy, danger }) => (
                        <button
                            key={key}
                            type="button"
                            role="menuitem"
                            tabIndex={-1}
                            disabled={busy}
                            onClick={() => { close({ returnFocus: true }); onSelect(); }}
                            className={`w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left text-sm font-bold hover:bg-slate-100 focus:bg-slate-100 outline-none disabled:opacity-60 ${danger ? 'text-red-600 border-t border-slate-100' : ''}`}
                        >
                            {busy ? <Loader2 size={20} className="animate-spin shrink-0" aria-hidden="true" /> : <Icon size={20} className="shrink-0" aria-hidden="true" />}
                            <span>
                                {label}
                                {hint && <span className="block text-[11px] font-medium text-slate-500">{hint}</span>}
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
