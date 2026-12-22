import { useCallback, useRef } from 'react';

/**
 * 日報の行の版（id → 読み込んだときの updated_at）。送信で expected_versions として送り、
 * 画面を開いた後に管理者などが直していたら DB が競合（PT409）で止める（docs/specs/daily-report-db-hardening.md §4.5）。
 * 送信の直前にサーバーから取り直した値では比べる意味が無いので、読み込み・保存の時点の値を覚えておく。
 * @returns rememberRecordVersions(rows, { overwrite }) は同じ関数を使い回す。overwrite: false なら覚えている版を残す
 */
export function useRecordVersions() {
    const recordVersionsRef = useRef(new Map());
    const rememberRecordVersions = useCallback((rows, { overwrite = true } = {}) => {
        (rows || []).forEach(r => {
            if (!r?.id || !r.updated_at) return;
            const key = String(r.id);
            if (overwrite || !recordVersionsRef.current.has(key)) recordVersionsRef.current.set(key, r.updated_at);
        });
    }, []);

    return { recordVersionsRef, rememberRecordVersions };
}
