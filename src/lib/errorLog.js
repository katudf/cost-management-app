import { supabase } from './supabase';
import { CLIENT_ERROR_KIND } from '../utils/constants';
import { isChunkLoadError } from '../utils/chunkLoad';
import { hasJapaneseReason, isNetworkError } from '../utils/errorMessage';
import { readJson, removeStorage, writeJson } from '../utils/safeStorage';

/**
 * 画面で起きたエラーを DB（client_errors）に残す（docs/specs/client-errors.md）。
 * - 拾うもの: 画面が止まったエラー（ErrorBoundary）・受け止めていないエラー・`console.error` に渡されたエラー
 * - 通信できない間とログイン前は端末にためておき、送れるようになったら送る
 * - 個人の情報や鍵は送る前に落とす。記録の失敗で利用者の操作を止めない
 */

const QUEUE_KEY = 'cost-app-client-errors';
const MAX_QUEUE = 20;
const FIRST_SEND_DELAY_MS = 3_000;
const SEND_INTERVAL_MS = 30_000;
const RANK = { [CLIENT_ERROR_KIND.HANDLED]: 0, [CLIENT_ERROR_KIND.UNHANDLED]: 1, [CLIENT_ERROR_KIND.CRASH]: 2 };

/** 利用者の打ち間違いなど、直す必要のないもの */
const EXPECTED_CODES = new Set(['invalid_credentials', 'PT409']);
const NOISE = /ResizeObserver loop|^Script error\.?$|AbortError|signal is aborted/i;

/** 鍵・メールアドレス・入力された値を伏せて、長さを切る */
export const scrub = (value, max) => String(value ?? '')
    // eslint-disable-next-line no-control-regex -- DB の jsonb に入れられない文字を落とす
    .replace(/\u0000/g, '')
    .replace(/eyJ[\w-]+(?:\.[\w-]+)*/g, '[鍵]')
    .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s):]*/g, '$1')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[メール]')
    .replace(/「[^」]*」/g, '「…」')
    .replace(/(invalid input (?:syntax|value)[^:]*: ).*/gi, '$1…')
    .replace(/\d{6,}/g, '[番号]')
    .slice(0, max)
    // 絵文字の途中で切れた片割れは jsonb が受け取れず、まとめて送る全部が失敗する
    .replace(/\p{Surrogate}/gu, '');

const isErrorLike = (v) => v instanceof Error || (!!v && typeof v === 'object' && typeof v.message === 'string' && v.message !== '');

/** 日本語に包み直したエラー（`new Error(errorReason(e), { cause: e })`）は、元のエラーを見る */
export const rootError = (error) => (isErrorLike(error?.cause) ? error.cause : error);

/** 記録するエラーか。通信の失敗・日本語で理由を返す入力の誤り・更新による読み直しは残さない */
export const shouldLog = (thrown, kind) => {
    const error = rootError(thrown);
    if (!isErrorLike(error) || isChunkLoadError(error) || isNetworkError(error)) return false;
    if (error.name === 'AbortError' || NOISE.test(error.message)) return false;
    return kind !== CLIENT_ERROR_KIND.HANDLED || !(hasJapaneseReason(error) || EXPECTED_CODES.has(String(error.code)));
};

/** 開いている画面。App.jsx の判定と揃える */
export const currentScreen = ({ pathname = '', search = '' } = globalThis.location ?? {}) => {
    const mode = new URLSearchParams(search).get('mode');
    return ['worker', 'schedule', 'inventory'].find((m) => mode === m || pathname.endsWith(`/${m}.html`)) ?? 'admin';
};

const sameError = (a, b) => ['uid', 'screen', 'code', 'message'].every((k) => (a[k] ?? '') === (b[k] ?? ''))
    && a.at.slice(0, 10) === b.at.slice(0, 10);

/** ためてある一覧に足す。同じエラーは回数を増やし、種別は重いほうにする。あふれたら古いものから捨てる */
export const addToQueue = (queue, entry, isSameOccurrence = false) => {
    const index = queue.findIndex((q) => sameError(q, entry));
    if (index < 0) return [...queue, entry].slice(-MAX_QUEUE);
    const old = queue[index];
    const heavier = RANK[entry.kind] > RANK[old.kind];
    const merged = {
        ...(heavier ? entry : old),
        at: entry.at,
        n: isSameOccurrence ? old.n : Math.min(old.n + entry.n, 999),
    };
    return queue.map((q, i) => (i === index ? merged : q));
};

/** 送り終えた分を一覧から除く。送っている間に増えた回数と、重くなった種別は残す */
export const removeSent = (queue, sent) => queue.flatMap((q) => {
    const done = sent.find((s) => sameError(s, q));
    if (!done) return [q];
    const rest = q.n - done.n;
    return rest > 0 || q.kind !== done.kind ? [{ ...q, n: Math.max(rest, 1) }] : [];
});

let memoryQueue = null; // 端末に保存できないときだけ使う
let installed = false;
let userId = null;
let timer = null;
let resend = false; // 送っている間に次のエラーが起きた
let lastSentAt = 0;
let seen = new WeakSet();

const readQueue = () => {
    const stored = memoryQueue ?? readJson(QUEUE_KEY);
    return Array.isArray(stored) ? stored : [];
};
const writeQueue = (queue) => {
    if (queue.length === 0) { memoryQueue = null; removeStorage(QUEUE_KEY); return; }
    memoryQueue = writeJson(QUEUE_KEY, queue) ? null : queue;
};

// 同じ端末で開いているタブが、同じ控えを二重に送らないようにする（使えない環境ではそのまま送る）
const withLock = (task) => (globalThis.navigator?.locks
    ? navigator.locks.request(QUEUE_KEY, { ifAvailable: true }, (lock) => (lock ? task() : undefined))
    : task());

const sendQueue = async () => {
    if (!supabase || !userId || globalThis.navigator?.onLine === false) return;
    const batch = readQueue();
    if (batch.length === 0) return;
    lastSentAt = Date.now();
    const sender = userId;
    try {
        const { error } = await supabase.rpc('log_client_errors', {
            // 別の人のログイン中に起きた分は、今の人の名前で残さない
            p_errors: batch.map(({ uid, ...entry }) => ({ ...entry, other_user: uid !== sender })),
        });
        if (error) throw error;
        // 送り終えてから除く（送っている途中に画面を読み直しても、控えが残っていて次に送れる）
        writeQueue(removeSent(readQueue(), batch));
    } catch (error) {
        // 次にエラーが起きたとき・通信が戻ったとき・開き直したときに送り直す。console.error は使わない（自分を記録してしまう）
        console.warn('エラーの記録を送れませんでした', error);
    }
};

const send = async () => {
    try {
        await withLock(sendQueue);
    } finally {
        timer = null; // 送り終えるまでは次の予約を入れない
        if (resend) { resend = false; schedule(); }
    }
};

function schedule() {
    if (!userId) return;
    if (timer) { resend = true; return; }
    timer = setTimeout(send, Math.max(FIRST_SEND_DELAY_MS, lastSentAt + SEND_INTERVAL_MS - Date.now()));
}

/** エラーを 1 件記録する。何が起きても例外を出さない */
export const logClientError = (error, { kind = CLIENT_ERROR_KIND.HANDLED, context = '' } = {}) => {
    if (!installed) return;
    try {
        if (!shouldLog(error, kind)) return;
        // 画面が止まったときは React と ErrorBoundary が同じエラーを続けて出すので、1 回と数える
        const root = rootError(error);
        const repeated = seen.has(root);
        seen.add(root);
        writeQueue(addToQueue(readQueue(), {
            at: new Date().toISOString(),
            uid: userId,
            kind,
            screen: currentScreen(),
            context: scrub(context, 200),
            code: scrub(root.code ?? root.name ?? '', 40),
            message: scrub(root.message, 500),
            stack: scrub(root.stack ?? error.stack, 4000),
            version: import.meta.env.VITE_APP_VERSION || '',
            n: 1,
        }, repeated));
        schedule();
    } catch { /* 記録できなくても、利用者の操作は続ける */ }
};

/** アプリの起動時に 1 回だけ呼ぶ（main.jsx）。手元の開発サーバーのエラーは残さない */
export const installErrorLog = () => {
    if (installed || !supabase || !(import.meta.env.PROD || import.meta.env.VITE_LOG_CLIENT_ERRORS)) return;
    installed = true;

    window.addEventListener('error', (e) => logClientError(e.error, { kind: CLIENT_ERROR_KIND.UNHANDLED }));
    window.addEventListener('unhandledrejection', (e) => logClientError(e.reason, { kind: CLIENT_ERROR_KIND.UNHANDLED }));
    window.addEventListener('online', schedule);

    // 受け止めたエラーは、どの画面も console.error に出している。1 つ目の文字列を「何をしていたか」として残す
    const original = console.error.bind(console);
    console.error = (...args) => {
        original(...args);
        const error = args.find(isErrorLike);
        if (error) logClientError(error, { context: typeof args[0] === 'string' ? args[0] : '' });
    };

    supabase.auth.onAuthStateChange((_event, session) => {
        userId = session?.user?.id ?? null;
        if (userId && readQueue().length > 0) schedule();
    });
};
