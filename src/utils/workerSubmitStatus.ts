/**
 * 作業員画面の送信状態の表示（docs/roadmap.md P1-2 / F-2）。
 *
 * 送信ボタンの上に「送信中」「未送信」「送信済み HH:MM」のどれかを出す。
 * 以前は送信完了の表示が 5 秒で消え、送ったのかどうかが後から分からなかった。
 */

export type SubmitStatusKind = 'saving' | 'unsent' | 'sent' | 'none';

export interface SubmitStatus {
    kind: SubmitStatusKind;
    /** 画面に出す文言（kind が none のときは空） */
    label: string;
}

/** 送信済みの記録: どの作業員・現場・日付を、いつ送ったか */
export interface SentStamp {
    key: string;
    /** ISO 8601 の日時 */
    at: string;
}

/** 送信済みの記録のキー（作業員・現場・日付） */
export const submitTargetKey = (
    workerId: string | number | null | undefined,
    projectId: string | number | null | undefined,
    date: string | null | undefined
): string => `${workerId ?? ''}|${projectId ?? ''}|${date ?? ''}`;

/** 日時を端末の時刻で HH:MM にする。読めなければ空 */
export const formatSentTime = (iso: string | null | undefined): string => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * 読み込んだ記録の updated_at のうち、いちばん新しいもの（送信済みの時刻として出す）。無ければ null。
 * 管理者が直した時刻も含まれるが、「会社に届いている」ことは変わらない。
 */
export const latestUpdatedAt = (records: Array<{ updated_at?: string | null }> | null | undefined): string | null => {
    let latest: string | null = null;
    let latestTime = -Infinity;
    for (const r of records || []) {
        if (!r?.updated_at) continue;
        const t = new Date(r.updated_at).getTime();
        if (Number.isNaN(t)) continue;
        if (t > latestTime) {
            latestTime = t;
            latest = r.updated_at;
        }
    }
    return latest;
};

/**
 * いまの送信状態。送信中 → 未送信の変更あり → 送信済み（いま表示している作業員・現場・日付のもの）の順に見る。
 * どれでもない（まだ何も入力も送信もしていない）ときは none。
 */
export const getSubmitStatus = ({
    isSaving, hasUnsavedChanges, sentStamp, currentKey,
}: {
    isSaving: boolean;
    hasUnsavedChanges: boolean;
    sentStamp: SentStamp | null | undefined;
    currentKey: string;
}): SubmitStatus => {
    if (isSaving) return { kind: 'saving', label: '送信中…' };
    if (hasUnsavedChanges) return { kind: 'unsent', label: '未送信の入力があります' };
    if (sentStamp && sentStamp.key === currentKey) {
        const time = formatSentTime(sentStamp.at);
        return { kind: 'sent', label: time ? `送信済み ${time}` : '送信済み' };
    }
    return { kind: 'none', label: '' };
};

/** 会社に届いていない日報の件数の文言 */
export const undeliveredReportsLabel = (count: number): string => `会社に届いていない日報 ${count}件`;
