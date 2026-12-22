import React from 'react';
import { X } from 'lucide-react';
import Modal from '../Modal';
import OwnPasswordChange from '../tabs/settings/OwnPasswordChange';

/**
 * 本人のパスワード変更（作業員の個人アカウントだけ）。
 */
export default function PasswordChangeDialog({ onClose }) {
    return (
        <Modal
            label="パスワード変更"
            onClose={onClose}
            closeOnBackdrop={false}
            overlayClassName="fixed inset-0 z-50 bg-black/50 flex items-start sm:items-center justify-center p-4 overflow-y-auto"
            className="w-full max-w-md bg-white rounded-2xl shadow-xl p-4 relative"
        >
            <button
                onClick={onClose}
                aria-label="閉じる"
                title="閉じる"
                className="absolute top-2 right-2 p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            >
                <X size={18} />
            </button>
            <OwnPasswordChange />
        </Modal>
    );
}
