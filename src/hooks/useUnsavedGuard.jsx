import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { useConfirm } from '../components/ConfirmProvider';
import { useToast } from '../components/Toast';
import { unsavedGuardMessage } from '../utils/unsavedGuard';

const UnsavedGuardContext = createContext(null);
const ALLOW = async () => true;

/**
 * 保存していない入力を、画面の移動で黙って失わないようにする（docs/roadmap.md P2-5 / U-2）。
 *
 * - 入力のある画面: `useUnsavedGuard({ label, isDirty, isSaving, onDiscard })` で登録する
 * - 移動する側（タブ・ホーム・ログアウト）: `const confirmLeave = useConfirmLeave();`
 *   `if (!(await confirmLeave())) return;` のあとで移動する
 *
 * ブラウザのタブを閉じる・読み込み直すときの警告（beforeunload）も、登録された画面の分をここで出す。
 */
export const UnsavedGuardProvider = ({ children }) => {
    const { confirm } = useConfirm();
    const { showToast } = useToast();
    const guardsRef = useRef(new Set());

    const register = useCallback((guardRef) => {
        guardsRef.current.add(guardRef);
        return () => { guardsRef.current.delete(guardRef); };
    }, []);

    const confirmLeave = useCallback(async () => {
        const guards = [...guardsRef.current].map(ref => ref.current);
        if (guards.some(g => g.isSaving)) {
            showToast('保存中です。保存が終わるまでお待ちください。', 'warning');
            return false;
        }
        const dirty = guards.filter(g => g.isDirty());
        if (dirty.length === 0) return true;
        const ok = await confirm({
            title: '変更を破棄しますか？',
            message: unsavedGuardMessage(dirty.map(g => g.label)),
            confirmText: '破棄して移動',
            cancelText: '編集を続ける',
            variant: 'danger',
        });
        if (ok) dirty.forEach(g => g.onDiscard?.());
        return ok;
    }, [confirm, showToast]);

    useEffect(() => {
        const handleBeforeUnload = (e) => {
            if (![...guardsRef.current].some(ref => ref.current.isDirty())) return;
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, []);

    const value = useMemo(() => ({ register, confirmLeave }), [register, confirmLeave]);
    return <UnsavedGuardContext.Provider value={value}>{children}</UnsavedGuardContext.Provider>;
};

/**
 * この画面に保存していない入力があることを知らせる。
 * @param {object} params
 * @param {string} params.label 確認の文に出す名前（「見積」「自社情報」など）
 * @param {boolean | (() => boolean)} params.isDirty ref で持つ値なら関数で渡す
 * @param {boolean} [params.isSaving] true の間は移動させない
 * @param {() => void} [params.onDiscard] 破棄を選んだとき。画面が消えずに残る入力や、端末への退避を戻す
 */
export const useUnsavedGuard = ({ label, isDirty, isSaving = false, onDiscard }) => {
    const register = useContext(UnsavedGuardContext)?.register;
    const guardRef = useRef(null);
    guardRef.current = { label, isSaving, onDiscard, isDirty: typeof isDirty === 'function' ? isDirty : () => isDirty };
    useEffect(() => register?.(guardRef), [register]);
};

/**
 * 入力のあるダイアログを閉じてよいかを確かめる関数。書きかけでなければ、何も聞かずに true。
 * `const requestClose = async () => { if (await confirmDiscard(isDirty)) onClose(); };`
 */
export const useDiscardConfirm = () => {
    const { confirm } = useConfirm();
    return useCallback(async (isDirty) => !isDirty || confirm({
        title: '入力を破棄しますか？',
        message: '保存していない入力があります。閉じると失われます。',
        confirmText: '破棄して閉じる',
        cancelText: '入力を続ける',
        variant: 'danger',
    }), [confirm]);
};

/** 画面を移動してよいかを確かめる関数。保存していない入力が無ければ、何も聞かずに true */
export const useConfirmLeave = () => useContext(UnsavedGuardContext)?.confirmLeave ?? ALLOW;
