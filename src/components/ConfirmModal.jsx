import React, { useId, useRef } from 'react';
import { AlertTriangle, HelpCircle, X } from 'lucide-react';
import Modal from './Modal';

const VARIANTS = {
    danger: {
        Icon: AlertTriangle,
        iconWrap: 'bg-red-100 text-red-600',
        confirmBtn: 'bg-red-600 hover:bg-red-700 shadow-red-200',
    },
    primary: {
        Icon: HelpCircle,
        iconWrap: 'bg-blue-100 text-blue-600',
        confirmBtn: 'bg-blue-600 hover:bg-blue-700 shadow-blue-200',
    },
};

/**
 * 確認のダイアログ。危険な操作（danger）では、Enter の押しすぎで実行されないよう「キャンセル」を選んだ状態で開く。
 */
const ConfirmModal = ({
    isOpen,
    onClose,
    onConfirm,
    title,
    message,
    confirmText = '削除する',
    cancelText = 'キャンセル',
    variant = 'danger',
}) => {
    const confirmBtnRef = useRef(null);
    const cancelBtnRef = useRef(null);
    const titleId = useId();
    const messageId = useId();

    if (!isOpen) return null;

    const { Icon, iconWrap, confirmBtn } = VARIANTS[variant] || VARIANTS.danger;

    return (
        <Modal
            onClose={onClose}
            labelledBy={titleId}
            describedBy={messageId}
            initialFocusRef={variant === 'primary' ? confirmBtnRef : cancelBtnRef}
            className="bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-200"
        >
            <div className="p-6">
                <div className="flex items-center justify-between mb-4">
                    <div className={`w-12 h-12 rounded-full flex items-center justify-center ${iconWrap}`}>
                        <Icon size={24} />
                    </div>
                    <button
                        onClick={onClose}
                        aria-label="閉じる"
                        title="閉じる"
                        className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400"
                    >
                        <X size={20} />
                    </button>
                </div>

                <h3 id={titleId} className="text-xl font-bold text-slate-900 mb-2">{title}</h3>
                <p id={messageId} className="text-slate-600 leading-relaxed whitespace-pre-line">{message}</p>
            </div>

            <div className="bg-slate-50 p-6 flex gap-3 justify-end border-t border-slate-100">
                <button
                    ref={cancelBtnRef}
                    onClick={onClose}
                    className="px-6 py-2.5 rounded-xl font-bold text-slate-600 hover:bg-slate-200 transition-all border border-slate-200 active:scale-95"
                >
                    {cancelText}
                </button>
                <button
                    ref={confirmBtnRef}
                    onClick={onConfirm}
                    className={`px-6 py-2.5 rounded-xl font-bold text-white shadow-lg transition-all active:scale-95 ${confirmBtn}`}
                >
                    {confirmText}
                </button>
            </div>
        </Modal>
    );
};

export default ConfirmModal;
