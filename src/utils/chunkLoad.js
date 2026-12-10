import { lazy } from 'react';

/**
 * 画面・重いライブラリを分けて読み込む（docs/roadmap.md P1-1）。
 *
 * デプロイで古いチャンクが消えたあとに、開いたままの画面が古いファイル名を読みに行くと
 * import が失敗する。そのときは1回だけ再読み込みして新しい版を取り直す。
 * 同じ失敗が続く（再読み込み直後にまた失敗する）ときは無限ループを避けてエラーを投げる。
 */
const RELOAD_KEY = 'chunk-reload-at';
const RELOAD_WINDOW_MS = 30_000;

export const isChunkLoadError = (error) => {
    const msg = String(error?.message || error || '');
    return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|ChunkLoadError/i.test(msg)
        || error?.name === 'ChunkLoadError';
};

/**
 * 失敗したら再読み込みすべきかを決める。直近に再読み込みしていれば false（ループ防止）。
 * storage・now は テスト用に差し替えられる。
 */
export const shouldReloadForChunkError = (error, storage = globalThis.sessionStorage, now = Date.now()) => {
    if (!isChunkLoadError(error)) return false;
    try {
        const last = Number(storage?.getItem(RELOAD_KEY) || 0);
        if (last && now - last < RELOAD_WINDOW_MS) return false;
        storage?.setItem(RELOAD_KEY, String(now));
    } catch {
        // sessionStorage が使えない環境では1回だけの保証ができないので再読み込みしない
        return false;
    }
    return true;
};

/** import() を包み、チャンクの読み込みに失敗したら再読み込みする */
export const loadChunk = async (importer) => {
    try {
        return await importer();
    } catch (error) {
        if (shouldReloadForChunkError(error)) {
            window.location.reload();
            // 再読み込みが始まるまで後続の処理（エラー表示など）を走らせない
            return new Promise(() => {});
        }
        throw error;
    }
};

/** React.lazy の代わり。読み込み失敗時の再読み込みつき */
export const lazyWithReload = (importer) => lazy(() => loadChunk(importer));
