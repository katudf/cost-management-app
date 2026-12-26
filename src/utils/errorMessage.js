import { isChunkLoadError } from './chunkLoad';

/**
 * エラーの原因を、利用者に見せる日本語にする（docs/roadmap.md P2-6 / U-5）。
 * 英語のエラー文をそのまま画面に出さない。使い方: `showToast('保存に失敗しました: ' + errorReason(e), 'error')`
 */

const JAPANESE = /[ぁ-んァ-ヶ一-龠]/;
const UNKNOWN = '原因を特定できませんでした。続くときはシステム管理者に連絡してください';

/** 通信できなかったことを表すエラー文（Chrome・Safari・Firefox で文が違う） */
const NETWORK = /failed to fetch|load failed|networkerror|network request failed|network ?error|fetch failed|failed to send a request to the edge function|err_internet|err_network/i;

const BY_CODE = {
    // PostgreSQL
    23505: '同じ内容がすでに登録されています',
    23503: 'ほかのデータで使われているか、元になるデータが見つかりません',
    23502: '必要な項目が入っていません',
    23514: '入れられない値が含まれています',
    '22P02': '入力した値の形が正しくありません',
    22001: '入力した文字が長すぎます',
    22003: '入力した数が大きすぎます',
    22007: '日付か時刻の形が正しくありません',
    22008: '日付か時刻の形が正しくありません',
    42501: 'この操作をする権限がありません',
    57014: '時間がかかりすぎたため中断しました。もう一度お試しください',
    40001: 'ほかの人の操作と重なりました。もう一度お試しください',
    '40P01': 'ほかの人の操作と重なりました。もう一度お試しください',
    53300: 'サーバーが混み合っています。少し待ってからお試しください',
    // API（PostgREST）
    PGRST116: '対象のデータが見つかりません。ほかの人が消した可能性があります。画面を読み込み直してください',
    PGRST301: 'ログインの期限が切れました。画面を読み込み直してください',
    PGRST303: 'ログインの期限が切れました。画面を読み込み直してください',
    PGRST202: 'アプリとサーバーの版が合っていません。画面を読み込み直してください',
    PGRST204: 'アプリとサーバーの版が合っていません。画面を読み込み直してください',
    // ログイン
    invalid_credentials: 'ログインIDかパスワードが違います',
    session_not_found: 'ログインの期限が切れました。ログインし直してください',
    session_expired: 'ログインの期限が切れました。ログインし直してください',
    refresh_token_not_found: 'ログインの期限が切れました。ログインし直してください',
    user_banned: 'このログインは使えなくなっています',
    same_password: '新しいパスワードが現在のパスワードと同じです',
    weak_password: 'パスワードが短すぎるか、弱すぎます',
    over_request_rate_limit: '操作の回数が多すぎます。少し待ってからお試しください',
    over_email_send_rate_limit: 'メールを送る回数が多すぎます。少し待ってからお試しください',
};

const textOf = (error) => (typeof error === 'string' ? error : String(error?.message ?? ''));

/** 通信できなかったエラーか（サーバーが返したエラーではない） */
export const isNetworkError = (error) => !isChunkLoadError(error) && NETWORK.test(textOf(error));

/**
 * すでに日本語で理由が書かれているエラーか（DB 関数や画面のチェックが返すもの）。
 * 英語の文が入力した値や列の名前を引用しているだけのもの（… type numeric: "三"）は数えない
 */
export const hasJapaneseReason = (error) => JAPANESE.test(textOf(error).replace(/".*"/gs, '').replace(/'[^']*'/g, ''));

/**
 * @param {unknown} error 例外・Supabase のエラー・文字列
 * @param {string} [fallback] 原因が分からないときの文（省略すると「原因を特定できませんでした…」）
 * @returns {string} 日本語の理由
 */
export const errorReason = (error, fallback = UNKNOWN) => {
    if (hasJapaneseReason(error)) return textOf(error);
    if (isChunkLoadError(error)) return 'アプリが更新された可能性があります。画面を読み込み直してください';
    if (isNetworkError(error)) return '通信できませんでした。電波の良いところで、もう一度お試しください';
    const code = error?.code == null ? '' : String(error.code);
    if (Object.prototype.hasOwnProperty.call(BY_CODE, code)) return BY_CODE[code];
    const status = Number(error?.status ?? error?.statusCode ?? error?.context?.status);
    if (status === 401) return 'ログインの期限が切れました。ログインし直してください';
    if (status === 413) return 'ファイルが大きすぎます';
    if (status === 429) return '操作の回数が多すぎます。少し待ってからお試しください';
    if (status >= 500) return 'サーバーで問題が起きています。少し待ってからお試しください';
    if (error?.name === 'QuotaExceededError') return 'この端末の空き容量が足りません';
    return code && fallback === UNKNOWN ? `${UNKNOWN}（番号: ${code}）` : fallback;
};
