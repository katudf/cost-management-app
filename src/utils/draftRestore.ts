/**
 * 作業員画面（WorkerApp）の下書き復元の受け渡し。
 *
 * 下書きを復元すると現場・日付が切り替わり、休憩設定と現場の読み込み（2つの effect）が走る。
 * その読み込みが復元した入力を上書きしないよう、「復元待ち」の目印（pendingRestoreRef）を置き、
 * 2つの effect がそれぞれ自分の分を消し込む。後から動いた側が目印を消す。
 * docs/specs/worker-daily-report-refactor.md §5.1・§5.4 ①。動きは切り出す前と同じ。
 */

/** 復元待ちの目印 */
export interface PendingRestore {
    projectId: string;
    date: string;
    /** 現場の読み込み（作業項目・記録）で復元内容を残したか */
    loadApplied: boolean;
    /** 休憩設定の読み込みで復元内容を残したか */
    breakApplied: boolean;
    /** 下書きが残業理由を持つか（古い下書きには無い。無ければ切替先の理由を DB から読む） */
    hasReason: boolean;
}

/**
 * 復元したときの目印を作る。いまと同じ現場・日付なら読み込みは走らないので null。
 * 日付が同じなら休憩設定は読み直さないので、はじめから breakApplied にする。
 */
export const buildPendingRestore = (
    draft: { selectedProjectId: string | number; selectedDate: string; overtimeReason?: unknown },
    selectedProjectId: string | number,
    selectedDate: string
): PendingRestore | null => {
    const sameDate = draft.selectedDate === selectedDate;
    const sameProject = String(draft.selectedProjectId) === String(selectedProjectId);
    return (sameDate && sameProject) ? null : {
        projectId: String(draft.selectedProjectId),
        date: draft.selectedDate,
        loadApplied: sameDate && sameProject,
        breakApplied: sameDate,
        hasReason: typeof draft.overtimeReason === 'string',
    };
};

/**
 * 読み込みの effect が目印を消し込む。
 * - kind 'break'（休憩設定）: 日付が一致し、まだ消し込んでいなければ applied
 * - kind 'load'（現場の読み込み）: 現場と日付が一致し、まだ消し込んでいなければ applied
 * 両方が消し込み終わったら next は null。当てはまらなければ pending をそのまま返す。
 * 元の目印は書き換えず、新しい目印を返す（呼び出し側が ref に入れ直す）。
 */
export const consumePendingRestore = (
    pending: PendingRestore | null,
    kind: 'break' | 'load',
    target: { projectId?: string | number; date: string }
): { applied: boolean; next: PendingRestore | null } => {
    if (!pending) return { applied: false, next: pending };
    if (kind === 'break') {
        if (pending.breakApplied || pending.date !== target.date) return { applied: false, next: pending };
        return { applied: true, next: pending.loadApplied ? null : { ...pending, breakApplied: true } };
    }
    if (pending.loadApplied || pending.projectId !== String(target.projectId) || pending.date !== target.date) {
        return { applied: false, next: pending };
    }
    return { applied: true, next: pending.breakApplied ? null : { ...pending, loadApplied: true } };
};
