// offlineCache（作業員画面のオフライン用キャッシュと未送信の下書きキュー）の今の動きを固定する。
// WorkerApp 分割のフェーズ0（docs/specs/worker-daily-report-refactor.md §3）。
// 端末に残っている下書きを消さないよう、キー名と中身の形を変えたらここで気付けるようにする。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    fetchWithCache,
    writeCache,
    removeCache,
    clearMasterCache,
    getDraftQueue,
    upsertDraft,
    removeDraft,
    removeWorkerDrafts,
    clearDraftQueue,
} from './offlineCache';
import { selectWorkerDrafts } from './draftQueueUtils';

// vitest の環境は node なので、メモリ上の localStorage と navigator.onLine を差し込む
const store = new Map();
const makeStorage = () => ({
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
});
let online = true;

beforeEach(() => {
    store.clear();
    online = true;
    vi.stubGlobal('localStorage', makeStorage());
    vi.stubGlobal('navigator', { get onLine() { return online; } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const QUEUE_KEY = 'cost-app-draft-queue';
const readQueueRaw = () => JSON.parse(store.get(QUEUE_KEY));

describe('キー名（端末に保存済みのデータを読めなくしないため、変えてはいけない）', () => {
    it('キャッシュは cost-app-cache-<key> に { data, cachedAt } で保存する', () => {
        writeCache('workers', [{ id: 1 }]);
        const raw = JSON.parse(store.get('cost-app-cache-workers'));
        expect(raw.data).toEqual([{ id: 1 }]);
        expect(typeof raw.cachedAt).toBe('string');
        expect(Number.isNaN(Date.parse(raw.cachedAt))).toBe(false);
    });

    it('下書きキューは cost-app-draft-queue に配列で保存する', () => {
        upsertDraft({ selectedProjectId: 3, selectedDate: '2026-12-01', workerName: '田中', workerId: 7 });
        expect(Array.isArray(readQueueRaw())).toBe(true);
        expect(readQueueRaw()).toHaveLength(1);
    });
});

describe('fetchWithCache', () => {
    it('取得できたらキャッシュに書き、fromCache: false で返す', async () => {
        const result = await fetchWithCache('k', async () => ({ data: [{ id: 1 }], error: null }));
        expect(result).toEqual({ data: [{ id: 1 }], fromCache: false });
        expect(JSON.parse(store.get('cost-app-cache-k')).data).toEqual([{ id: 1 }]);
    });

    it('空配列はキャッシュしない（前のキャッシュも残る）', async () => {
        writeCache('k', [{ id: 1 }]);
        const result = await fetchWithCache('k', async () => ({ data: [], error: null }));
        expect(result).toEqual({ data: [], fromCache: false });
        expect(JSON.parse(store.get('cost-app-cache-k')).data).toEqual([{ id: 1 }]);
    });

    it('null もキャッシュしない', async () => {
        await fetchWithCache('k', async () => ({ data: null, error: null }));
        expect(store.has('cost-app-cache-k')).toBe(false);
    });

    it('空でないオブジェクトはキャッシュする', async () => {
        await fetchWithCache('k', async () => ({ data: { hourly_wage: 2500 }, error: null }));
        expect(JSON.parse(store.get('cost-app-cache-k')).data).toEqual({ hourly_wage: 2500 });
    });

    it('error が返ったらキャッシュを返す', async () => {
        writeCache('k', [{ id: 1 }]);
        const result = await fetchWithCache('k', async () => ({ data: null, error: new Error('x') }));
        expect(result).toEqual({ data: [{ id: 1 }], fromCache: true });
    });

    it('fetcher が throw してもキャッシュを返す', async () => {
        writeCache('k', [{ id: 2 }]);
        const result = await fetchWithCache('k', async () => { throw new Error('Failed to fetch'); });
        expect(result).toEqual({ data: [{ id: 2 }], fromCache: true });
    });

    it('失敗してキャッシュも無ければ throw する', async () => {
        const error = new Error('Failed to fetch');
        await expect(fetchWithCache('k', async () => ({ data: null, error }))).rejects.toBe(error);
    });

    it('オフラインでキャッシュがあれば、fetcher を呼ばずにキャッシュを返す', async () => {
        writeCache('k', [{ id: 3 }]);
        online = false;
        const fetcher = vi.fn(async () => ({ data: [{ id: 9 }], error: null }));
        const result = await fetchWithCache('k', fetcher);
        expect(result).toEqual({ data: [{ id: 3 }], fromCache: true });
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('オフラインでもキャッシュが無ければ fetcher を呼ぶ', async () => {
        online = false;
        const fetcher = vi.fn(async () => ({ data: [{ id: 9 }], error: null }));
        const result = await fetchWithCache('k', fetcher);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ data: [{ id: 9 }], fromCache: false });
    });

    it('壊れたキャッシュは無いものとして扱う', async () => {
        store.set('cost-app-cache-k', '{壊れた');
        await expect(fetchWithCache('k', async () => ({ data: null, error: new Error('x') }))).rejects.toThrow('x');
    });

    it('キャッシュに入れた空配列（writeCache）は、失敗時にそのまま返す', async () => {
        writeCache('k', []);
        const result = await fetchWithCache('k', async () => ({ data: null, error: new Error('x') }));
        expect(result).toEqual({ data: [], fromCache: true });
    });
});

describe('writeCache / removeCache / clearMasterCache', () => {
    it('writeCache は空配列も書く（保存・削除の後で古い行を残さないため）', () => {
        writeCache('k', [{ id: 1 }]);
        writeCache('k', []);
        expect(JSON.parse(store.get('cost-app-cache-k')).data).toEqual([]);
    });

    it('removeCache は1件だけ消す', () => {
        writeCache('a', [1]);
        writeCache('b', [2]);
        removeCache('a');
        expect(store.has('cost-app-cache-a')).toBe(false);
        expect(store.has('cost-app-cache-b')).toBe(true);
    });

    it('clearMasterCache はキャッシュだけを消し、下書きなど他のキーは残す', () => {
        writeCache('a', [1]);
        writeCache('b', [2]);
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerName: '田中' });
        store.set('cost-app-worker:uid', '{"id":1}');
        clearMasterCache();
        expect([...store.keys()].sort()).toEqual([QUEUE_KEY, 'cost-app-worker:uid'].sort());
    });

    it('localStorage が例外を投げても呼び出し側に伝えない', () => {
        vi.stubGlobal('localStorage', {
            getItem: () => { throw new Error('denied'); },
            setItem: () => { throw new Error('QuotaExceededError'); },
            removeItem: () => { throw new Error('denied'); },
            key: () => null,
            get length() { throw new Error('denied'); },
        });
        expect(() => writeCache('k', [1])).not.toThrow();
        expect(() => removeCache('k')).not.toThrow();
        expect(() => clearMasterCache()).not.toThrow();
    });
});

describe('下書きキュー', () => {
    it('getDraftQueue: 無い・壊れている・配列でないときは空配列', () => {
        expect(getDraftQueue()).toEqual([]);
        store.set(QUEUE_KEY, '{壊れた');
        expect(getDraftQueue()).toEqual([]);
        store.set(QUEUE_KEY, '{"a":1}');
        expect(getDraftQueue()).toEqual([]);
    });

    it('upsertDraft: 入力内容に queueKey と timestamp が付く', () => {
        const draft = { selectedProjectId: 3, selectedDate: '2026-12-01', workerName: '田中', workerId: 7, tasks: [{ id: 1 }], isAutoSaved: true };
        const { entry, saved } = upsertDraft(draft);
        expect(saved).toBe(true);
        expect(entry).toMatchObject(draft);
        expect(entry.queueKey).toBe('3__2026-12-01__#7');
        expect(Number.isNaN(Date.parse(entry.timestamp))).toBe(false);
        expect(Object.keys(entry).sort()).toEqual([...Object.keys(draft), 'queueKey', 'timestamp'].sort());
        expect(readQueueRaw()).toEqual([entry]);
    });

    it('upsertDraft: 作業員 ID が無ければ名前でキーを作る', () => {
        const { entry } = upsertDraft({ selectedProjectId: 3, selectedDate: '2026-12-01', workerName: '田中' });
        expect(entry.queueKey).toBe('3__2026-12-01__田中');
    });

    it('upsertDraft: 同じ作業員・現場・日付は位置を変えずに上書きする', () => {
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerId: 7, note: '1回目' });
        upsertDraft({ selectedProjectId: 2, selectedDate: '2026-12-01', workerId: 7 });
        upsertDraft({ selectedProjectId: '1', selectedDate: '2026-12-01', workerId: '7', note: '2回目' });
        const queue = getDraftQueue();
        expect(queue).toHaveLength(2);
        expect(queue[0].note).toBe('2回目');
        expect(String(queue[1].selectedProjectId)).toBe('2');
    });

    it('upsertDraft: 別の作業員の同じ現場・日付は別の下書きになる', () => {
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerId: 7 });
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerId: 8 });
        expect(getDraftQueue()).toHaveLength(2);
    });

    it('upsertDraft: 書けなかったら saved: false を返し、例外は出さない', () => {
        vi.stubGlobal('localStorage', { ...makeStorage(), setItem: () => { throw new Error('QuotaExceededError'); } });
        let result;
        expect(() => { result = upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01' }); }).not.toThrow();
        expect(result.saved).toBe(false);
        expect(result.entry.queueKey).toBe('1__2026-12-01');
    });

    it('removeDraft: 指定の作業員・現場・日付だけを消し、残りのキューを返す', () => {
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerName: '田中', workerId: 7 });
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-02', workerName: '田中', workerId: 7 });
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerName: '佐藤', workerId: 8 });
        const { queue, saved } = removeDraft('1', '2026-12-01', '田中', 7);
        expect(saved).toBe(true);
        expect(queue.map(d => d.queueKey)).toEqual(['1__2026-12-02__#7', '1__2026-12-01__#8']);
        expect(getDraftQueue()).toEqual(queue);
    });

    it('removeWorkerDrafts: その作業員の下書きだけを消す', () => {
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerName: '田中', workerId: 7 });
        upsertDraft({ selectedProjectId: 2, selectedDate: '2026-12-01', workerName: '田中', workerId: 7 });
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01', workerName: '佐藤', workerId: 8 });
        const { queue } = removeWorkerDrafts('田中', 7);
        expect(queue.map(d => d.workerName)).toEqual(['佐藤']);
    });

    it('clearDraftQueue: キューのキーごと消す', () => {
        upsertDraft({ selectedProjectId: 1, selectedDate: '2026-12-01' });
        clearDraftQueue();
        expect(store.has(QUEUE_KEY)).toBe(false);
        expect(getDraftQueue()).toEqual([]);
    });
});

describe('今の形の下書き（フィクスチャ）を読める', () => {
    // 2026-12 時点で WorkerApp の自動保存（upsertDraft）が書く形。端末に残っている下書きはこの形をしている
    const FIXTURE = [{
        workerName: '田中 一郎',
        workerId: 7,
        selectedProjectId: '12',
        selectedDate: '2026-12-01',
        tasks: [{
            id: 101,
            name: '外壁：下塗り',
            target_hours: 40,
            progress_percentage: 30,
            saved_progress: 30,
            time_slots: [
                { slot_id: 'existing-555', record_id: 555, start_time: '08:00', end_time: '17:00', is_overnight: false },
                { slot_id: 'new-1733000000000', record_id: null, start_time: '18:00', end_time: '19:00', is_overnight: false },
            ],
            deleted_record_ids: [554],
            today_note: '北面',
            work_allowance: false,
        }],
        subcontractors: [{ id: 'temp-11111111-2222-4333-8444-555555555555', company_name: '山田塗装', worker_count: 2 }],
        deletedSubcontractorIds: [],
        breakDurations: [30, 60, 30],
        overtimeReason: '雨で遅れた分',
        departureTime: '',
        isAutoSaved: true,
        queueKey: '12__2026-12-01__#7',
        timestamp: '2026-12-01T09:30:00.000Z',
    }];

    it('getDraftQueue がそのまま読み、本人の下書きとして選べる', () => {
        store.set(QUEUE_KEY, JSON.stringify(FIXTURE));
        const queue = getDraftQueue();
        expect(queue).toEqual(FIXTURE);
        expect(selectWorkerDrafts(queue, '田中 一郎', 7)).toHaveLength(1);
        // 名前を変えても ID で本人の下書きと分かる
        expect(selectWorkerDrafts(queue, '田中 1郎', 7)).toHaveLength(1);
        expect(selectWorkerDrafts(queue, '佐藤', 8)).toHaveLength(0);
    });

    it('同じ作業員・現場・日付で書き直すと、フィクスチャの1件が上書きされる（数値の id でも同じ下書き）', () => {
        store.set(QUEUE_KEY, JSON.stringify(FIXTURE));
        upsertDraft({ ...FIXTURE[0], selectedProjectId: 12, overtimeReason: '直した' });
        const queue = getDraftQueue();
        expect(queue).toHaveLength(1);
        expect(queue[0].overtimeReason).toBe('直した');
    });

    it('removeDraft で消せる', () => {
        store.set(QUEUE_KEY, JSON.stringify(FIXTURE));
        expect(removeDraft(12, '2026-12-01', '田中 一郎', 7).queue).toEqual([]);
    });
});
