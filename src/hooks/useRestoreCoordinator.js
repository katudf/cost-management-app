import { useMemo, useRef } from 'react';
import { buildPendingRestore, consumePendingRestore } from '../utils/draftRestore';

/**
 * 作業員画面: 下書きを復元したとき、現場・日付の切替に伴う読み込みが復元した内容を上書きしないための受け渡し
 * （docs/specs/worker-daily-report-refactor.md §5.4 ①②）。
 *
 * 復元すると現場・日付が変わり、休憩設定と現場の読み込み（2つの effect）が走る。それぞれが consume で自分の分を消し込む。
 * 読み込みの途中で復元されたときは、始める前に作った wasRestored が true になる。
 * 返すオブジェクトは同じものを使い回すので、effect の依存に入れても読み直しは起きない。
 */
export function useRestoreCoordinator() {
    // 復元の世代番号。読み込み開始後に復元された場合は、その読み込み結果で入力内容を上書きしない
    const seqRef = useRef(0);
    // 復元で現場・日付が切り替わった場合、切替後の読み込みで復元内容を上書きしないための目印
    const pendingRef = useRef(null);

    return useMemo(() => ({
        /** 復元を始める。現場・日付の切替より前に呼ぶ */
        begin(draft, selectedProjectId, selectedDate) {
            seqRef.current += 1;
            pendingRef.current = buildPendingRestore(draft, selectedProjectId, selectedDate);
        },
        /**
         * 読み込みの effect が自分の分を消し込む。
         * @param {'break'|'load'} kind
         * @param {{ projectId?: string|number, date: string }} target
         * @returns {{ applied: boolean, hasReason: boolean }} applied なら復元した内容を残す。hasReason は下書きが残業の理由を持つか
         */
        consume(kind, target) {
            const pending = pendingRef.current;
            const { applied, next } = consumePendingRestore(pending, kind, target);
            pendingRef.current = next;
            return { applied, hasReason: applied && pending.hasReason === true };
        },
        /** 読み込みを始めるときに呼ぶ。返した関数は、そのあとに復元されていれば true を返す */
        trackLoad() {
            const startSeq = seqRef.current;
            return () => seqRef.current !== startSeq;
        },
    }), []);
}
