import { PAID_LEAVE_REQUEST_STATUS } from './constants';

/**
 * 「休み」の入り口に付ける目印（docs/specs/paid-leave.md §14）。
 * LINE WORKS で知らせた「承認のお願い」と「承認の結果」が、休みの画面にあることを示す。
 * - 承認のお願い: 自分が決める承認待ち（決めるまで出し続ける。事務所が代わりに決める分は数えない）
 * - 承認の結果: 自分の申請が承認・却下された、または事務所に取り消された。休みの画面を開くまで出す
 */

/** 初めて使う端末では、この日数より前の結果は見たことにする（古い結果で目印が出続けないように） */
export const LEAVE_NOTICE_INITIAL_DAYS = 7;

const SEEN_KEY_PREFIX = 'leaveNoticeSeenAt:';

/** 結果を最後に見た時刻（ISO）。無ければ初めて使う端末として LEAVE_NOTICE_INITIAL_DAYS 日前 */
export const readLeaveNoticeSeenAt = (employeeId, now = new Date(), storage = globalThis.localStorage) => {
    const fallback = new Date(now.getTime() - LEAVE_NOTICE_INITIAL_DAYS * 86400000).toISOString();
    if (!employeeId || !storage) return fallback;
    try {
        const saved = storage.getItem(`${SEEN_KEY_PREFIX}${employeeId}`);
        return saved && !Number.isNaN(Date.parse(saved)) ? saved : fallback;
    } catch {
        return fallback;
    }
};

/**
 * 休みの画面を開いたら、今までの結果を見たことにする。
 * 残すのは端末の時計ではなく、見た結果のうち最も新しい決めた時刻（DB の時計）。端末の時計がずれていても数え違えない。
 * @param {string|null} seenAt 見たことにする時刻（ISO）。無ければ何もしない
 */
export const writeLeaveNoticeSeenAt = (employeeId, seenAt, storage = globalThis.localStorage) => {
    if (!employeeId || !seenAt || !storage) return;
    try {
        storage.setItem(`${SEEN_KEY_PREFIX}${employeeId}`, new Date(seenAt).toISOString());
    } catch {
        // 保存できない端末（プライベートモードなど）では目印が残るだけ
    }
};

/**
 * まだ見ていない結果（知らせが届く結果だけ）。
 * @param {Array} requests 自分の申請（decided_at・cancelled_by つき）
 * @param {string} seenAt 最後に見た時刻（ISO）
 * @param {string|null} myUserId ログインしている人の auth の ID（自分で取り消した分は数えない）
 */
export const unseenLeaveResults = (requests, seenAt, myUserId) => (requests || []).filter(r => {
    // DB の時刻（+00:00 など）と残した時刻（Z）は書き方が違うので、文字ではなく時刻の値で比べる
    const decided = r.decided_at ? Date.parse(r.decided_at) : NaN;
    if (Number.isNaN(decided) || decided <= Date.parse(seenAt)) return false;
    if (r.status === PAID_LEAVE_REQUEST_STATUS.APPROVED || r.status === PAID_LEAVE_REQUEST_STATUS.REJECTED) return true;
    // 取り消しは、事務・管理者が取り消したときだけ本人に知らせが届く（自分で取りやめた分・日報で消した分は数えない）
    return r.status === PAID_LEAVE_REQUEST_STATUS.CANCELLED && !r.ended_by_removal
        && !!r.cancelled_by && r.cancelled_by !== myUserId;
});

/** 見たことにする時刻: 結果のうち最も新しい決めた時刻（結果が無ければ null） */
export const latestDecidedAt = (results) => (results || []).reduce((latest, r) => {
    const t = r.decided_at ? Date.parse(r.decided_at) : NaN;
    if (Number.isNaN(t)) return latest;
    return latest === null || t > Date.parse(latest) ? new Date(t).toISOString() : latest;
}, null);

/**
 * 目印の中身。
 * @param {{ queue: Array, results: Array }} notices
 * @returns {{ approvals: number, results: number, total: number, label: string }}
 */
export const summarizeLeaveNotices = ({ queue, results }) => {
    const approvals = (queue || []).filter(q => !q.proxy).length;
    const resultCount = (results || []).length;
    const parts = [];
    if (approvals > 0) parts.push(`あなたが決める承認待ち ${approvals}件`);
    if (resultCount > 0) parts.push(`有給の承認の結果 ${resultCount}件`);
    return { approvals, results: resultCount, total: approvals + resultCount, label: parts.join('・') };
};
