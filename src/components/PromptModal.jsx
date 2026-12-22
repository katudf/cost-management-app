import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Pencil, X } from 'lucide-react';
import Modal from './Modal';

// variant: 'default'（名前の入力など）/ 'danger'（現場の削除など、元に戻せない操作の確認）
const VARIANTS = {
    default: {
        Icon: Pencil,
        iconWrap: 'bg-blue-100 text-blue-600',
        input: 'focus:border-blue-500 focus:ring-blue-200',
        confirmBtn: 'bg-blue-600 hover:bg-blue-700 shadow-blue-200',
    },
    danger: {
        Icon: AlertTriangle,
        iconWrap: 'bg-red-100 text-red-600',
        input: 'focus:border-red-500 focus:ring-red-200',
        confirmBtn: 'bg-red-600 hover:bg-red-700 shadow-red-200',
    },
};

const PromptDialog = ({
    onCancel,
    onConfirm,
    title,
    message,
    defaultValue = '',
    placeholder = '',
    confirmText = '追加する',
    cancelText = 'キャンセル',
    variant = 'default',
}) => {
    const { Icon, iconWrap, input: inputFocus, confirmBtn } = VARIANTS[variant] || VARIANTS.default;
    const [value, setValue] = useState(defaultValue);
    const inputRef = useRef(null);
    const titleId = useId();

    // 開いたら、入っている文字を選んだ状態にする（フォーカスは Modal が当てる）
    useEffect(() => { inputRef.current?.select(); }, []);

    const submit = () => {
        const trimmed = value.trim();
        if (!trimmed) return; // 空入力は確定不可
        onConfirm?.(trimmed);
    };

    return (
        <Modal
            onClose={onCancel}
            labelledBy={titleId}
            initialFocusRef={inputRef}
            className="bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden animate-in zoom-in-95 duration-200"
        >
            <div className="p-6">
                <div className="flex items-center justify-between mb-4">
                    <div className={`w-12 h-12 rounded-full flex items-center justify-center ${iconWrap}`}>
                        <Icon size={22} />
                    </div>
                    <button
                        onClick={onCancel}
                        aria-label="閉じる"
                        title="閉じる"
                        className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400"
                    >
                        <X size={20} />
                    </button>
                </div>

                <h3 id={titleId} className="text-xl font-bold text-slate-900 mb-2">{title}</h3>
                {message && <p className="text-slate-600 leading-relaxed mb-3 whitespace-pre-line">{message}</p>}

                <input
                    ref={inputRef}
                    type="text"
                    value={value}
                    placeholder={placeholder}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                        // 日本語入力の変換を確定する Enter では送らない
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            submit();
                        }
                    }}
                    className={`w-full h-12 px-4 rounded-xl border border-slate-300 focus:ring-2 outline-none text-base ${inputFocus}`}
                />
            </div>

            <div className="bg-slate-50 p-6 flex gap-3 justify-end border-t border-slate-100">
                <button
                    onClick={onCancel}
                    className="px-6 py-2.5 rounded-xl font-bold text-slate-600 hover:bg-slate-200 transition-all border border-slate-200 active:scale-95"
                >
                    {cancelText}
                </button>
                <button
                    onClick={submit}
                    disabled={!value.trim()}
                    className={`px-6 py-2.5 rounded-xl font-bold text-white shadow-lg transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${confirmBtn}`}
                >
                    {confirmText}
                </button>
            </div>
        </Modal>
    );
};

/** 文字を入力してもらうダイアログ。開くたびに defaultValue から始める */
const PromptModal = ({ isOpen, ...props }) => (isOpen ? <PromptDialog {...props} /> : null);

export default PromptModal;
