import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';

/**
 * 通知（Toast）。docs/roadmap.md P1-3 で作り直した。
 * - 位置は画面ごとに ToastProvider の position で決める（App.jsx）。作業員画面・在庫は上部（'top'）、管理画面は右下（'bottom-right'）。
 * - エラーは自動で消さない（読む前に消えると、送信に失敗したことに気づけない）。閉じるボタンで消す。
 * - 読み上げ: エラーは role="alert"（assertive）、それ以外は role="status"（polite）。
 * - 閉じる・操作ボタンのタップ領域は 44px 以上。
 */
const ToastContext = createContext(null);

// 自動で消えるまでの時間（ミリ秒）。null は自動で消さない
export const TOAST_DURATION_MS = {
    success: 4000,
    info: 5000,
    warning: 8000,
    error: null,
};

export const toastDuration = (type, override) => {
    if (override !== undefined) return override;
    return Object.prototype.hasOwnProperty.call(TOAST_DURATION_MS, type) ? TOAST_DURATION_MS[type] : TOAST_DURATION_MS.info;
};

const POSITION_CLASS = {
    'top': 'top-2 inset-x-0 mx-auto items-center px-2',
    'bottom-right': 'bottom-4 right-4 items-end',
};

// 同時に出す件数の上限。超えたらエラー以外を古いものから消す。
// エラーは閉じるまで残す（上限で押し出すと、読む前に消えて失敗に気づけない）
const MAX_TOASTS = 4;

/** 上限を超えた分を落とす。エラー以外を古い順に落とし、エラーは残す */
export const trimToasts = (toasts, max = MAX_TOASTS) => {
    let over = toasts.length - max;
    if (over <= 0) return toasts;
    return toasts.filter(t => {
        if (over > 0 && t.type !== 'error') {
            over -= 1;
            return false;
        }
        return true;
    });
};

export const ToastProvider = ({ children, position = 'bottom-right' }) => {
    const [toasts, setToasts] = useState([]);

    // options.action: { label, onClick } を渡すと通知内にボタンを出す（例: 「元に戻す」）
    // options.duration: 自動で消えるまでのミリ秒（null で消さない）。省略時は種類ごとの既定値
    const showToast = useCallback((message, type = 'info', options = {}) => {
        const id = `${Date.now()}_${Math.random()}`;
        setToasts(prev => {
            // 同じ文言・種類の通知が出ている間は重ねない（連打や再送の繰り返しで同じエラーが並ぶのを防ぐ）
            const rest = prev.filter(t => !(t.message === message && t.type === type));
            return trimToasts([...rest, { id, message, type, action: options.action || null, duration: toastDuration(type, options.duration) }]);
        });
    }, []);

    const removeToast = useCallback((id) => {
        setToasts(prev => prev.filter(t => t.id !== id));
    }, []);

    const top = position === 'top';
    const list = top ? [...toasts].reverse() : toasts; // 上部は新しいものを上に

    return (
        <ToastContext.Provider value={{ showToast }}>
            {children}
            <div className={`fixed z-[9999] flex flex-col gap-2 pointer-events-none ${POSITION_CLASS[position] || POSITION_CLASS['bottom-right']}`}>
                {list.map(toast => (
                    <ToastItem key={toast.id} toast={toast} onRemove={removeToast} fromTop={top} />
                ))}
            </div>
        </ToastContext.Provider>
    );
};

const STYLE = {
    error: { bg: 'bg-red-50 border-red-300 text-red-800', icon: AlertCircle, iconColor: 'text-red-500' },
    success: { bg: 'bg-green-50 border-green-200 text-green-800', icon: CheckCircle2, iconColor: 'text-green-500' },
    warning: { bg: 'bg-amber-50 border-amber-300 text-amber-900', icon: AlertTriangle, iconColor: 'text-amber-500' },
    info: { bg: 'bg-blue-50 border-blue-200 text-blue-800', icon: Info, iconColor: 'text-blue-500' },
};

const ToastItem = ({ toast, onRemove, fromTop }) => {
    const [isVisible, setIsVisible] = useState(false);
    const removingRef = useRef(false);

    const close = useCallback(() => {
        if (removingRef.current) return;
        removingRef.current = true;
        setIsVisible(false);
        setTimeout(() => onRemove(toast.id), 300); // フェードアウトを待つ
    }, [onRemove, toast.id]);

    useEffect(() => {
        const raf = requestAnimationFrame(() => setIsVisible(true));
        if (toast.duration == null) return () => cancelAnimationFrame(raf);
        const timer = setTimeout(close, toast.duration);
        return () => { cancelAnimationFrame(raf); clearTimeout(timer); };
    }, [toast.duration, close]);

    const style = STYLE[toast.type] || STYLE.info;
    const Icon = style.icon;
    const isError = toast.type === 'error';
    const hidden = fromTop ? '-translate-y-full opacity-0' : 'translate-x-full opacity-0';
    const shown = fromTop ? 'translate-y-0 opacity-100' : 'translate-x-0 opacity-100';

    return (
        <div
            role={isError ? 'alert' : 'status'}
            aria-live={isError ? 'assertive' : 'polite'}
            aria-atomic="true"
            className={`pointer-events-auto flex items-start gap-2 pl-4 py-2 pr-1 rounded-lg border shadow-lg w-96 max-w-[calc(100vw-1rem)] transition-all duration-300 ease-out transform ${isVisible ? shown : hidden} ${style.bg}`}
        >
            <Icon className={`mt-2.5 shrink-0 ${style.iconColor}`} size={18} aria-hidden="true" />
            <div className="flex-1 text-sm font-medium py-2 break-words">
                {toast.message}
                {toast.action && (
                    <button
                        type="button"
                        onClick={() => {
                            toast.action.onClick();
                            close();
                        }}
                        className="block mt-1 min-h-[44px] px-1 -mx-1 text-sm font-bold underline underline-offset-2 hover:opacity-70 transition"
                    >
                        {toast.action.label}
                    </button>
                )}
            </div>
            <button
                type="button"
                aria-label="通知を閉じる"
                title="通知を閉じる"
                onClick={close}
                className="shrink-0 w-11 h-11 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-600 hover:bg-black/5 transition"
            >
                <X size={18} />
            </button>
        </div>
    );
};

export const useToast = () => {
    const context = useContext(ToastContext);
    if (!context) {
        throw new Error('useToast must be used within a ToastProvider');
    }
    return context;
};
