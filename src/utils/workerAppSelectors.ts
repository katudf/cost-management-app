/**
 * 作業員画面（WorkerApp）の起動時の作業員の決定と、日報のオフライン用キャッシュのキー。
 *
 * もともと WorkerApp.jsx に書かれていたものを、React に依存しない純粋関数として切り出した
 * （docs/specs/worker-daily-report-refactor.md §5.1、フェーズ1）。動きは切り出す前と同じ。
 */
import { WORKER_TYPE } from './constants';
import { isResigned } from './resignation';

type Id = string | number;

/** 名簿（workers_directory）の行のうち、ここで使う列 */
export interface DirectoryWorker {
    id: Id;
    name?: string | null;
    resignation_date?: string | null;
    worker_type?: string | null;
    subcontractor_id?: Id | null;
    show_in_assignment?: boolean | null;
    [key: string]: unknown;
}

/**
 * 日報を入力できる作業員（名前があり、退職しておらず、事務でなく、下請け会社の配置行でない）。
 * 退職の判定は DB と同じく「退職日が今日以前」。today は省略すると今日。
 */
export const selectableWorkersOf = <T extends DirectoryWorker>(directory: T[], today?: Date): T[] =>
    directory.filter(w => w.name && w.name.trim() !== '' && !isResigned(w.resignation_date, today)
        && w.worker_type !== WORKER_TYPE.OFFICE && !w.subcontractor_id);

/** 配置表（閲覧専用）に出す作業員（管理画面の配置表と同じく「配置表に表示」で判定し、属性は問わない） */
export const assignmentWorkersOf = <T extends DirectoryWorker>(directory: T[], today?: Date): T[] =>
    directory.filter(w => w.name && w.name.trim() !== '' && !isResigned(w.resignation_date, today)
        && w.show_in_assignment !== false);

/**
 * 担当者（代理入力）が入力する作業員を決める。次の順で選ぶ:
 * 管理画面の「日報編集」リンクの ?workerId=<id> → この端末で前回選んだ作業員（退職・削除されていたら使わない）
 * → 担当者兼作業員なら本人（名簿の最新の内容に差し替える）→ 名簿の先頭。どれも無ければ null。
 */
export const chooseStaffWorker = <T extends DirectoryWorker>({
    workerIdParam, directory, selectableWorkers, savedWorker, currentWorker,
}: {
    workerIdParam: string | null;
    directory: T[] | null | undefined;
    selectableWorkers: T[] | null | undefined;
    savedWorker: { id: Id } | null | undefined;
    currentWorker: T | null | undefined;
}): T | null => {
    const targetWorker = workerIdParam && directory
        ? directory.find(w => String(w.id) === workerIdParam)
        : null;
    const savedInList = savedWorker && selectableWorkers?.find(w => String(w.id) === String(savedWorker.id));
    return targetWorker || savedInList
        || (currentWorker ? freshWorker(directory, currentWorker) : null)
        || selectableWorkers?.[0] || null;
};

/**
 * 名簿の最新の内容に差し替える（管理者が名前を直していることがあるため）。名簿に無ければそのまま。
 * 古い名前のままだと日報が旧名で保存され、職長の判定（名前と ID の照合）にも通らない。
 */
export const freshWorker = <T extends DirectoryWorker>(directory: T[] | null | undefined, worker: T): T =>
    directory?.find(w => String(w.id) === String(worker?.id)) || worker;

// ---------- 日報のオフライン用キャッシュのキー ----------
// 読み込みと、保存・削除後の書き直しで同じものを使う。端末に残っているキャッシュを読めなくしないよう、形を変えないこと。

export const taskRecordsCacheKey = (projectId: Id, workerId: Id, date: string): string =>
    `task-records-${projectId}-${workerId}-${date}`;
export const workerDailyRecordsCacheKey = (workerId: Id, date: string): string =>
    `worker-daily-records-${workerId}-${date}`;
export const allTaskRecordsCacheKey = (projectId: Id): string => `all-task-records-${projectId}`;

/**
 * 保存・削除が成功した後に書き直すキャッシュの一覧（offlineCache の writeCache / removeCache に渡す）。
 * latestDailyRecords が null（取り直せなかった）なら、古い内容を残さないよう消す。
 * 職長用の現場全体の日報は件数が多いので書き直さず、古い内容だけ消す。
 */
export const planDailyRecordCacheRefresh = <R extends { project_id: Id }>(
    workerId: Id, date: string, projectIds: Iterable<Id>, latestDailyRecords: R[] | null
): { writes: Array<{ key: string; data: R[] }>; removes: string[] } => {
    const writes: Array<{ key: string; data: R[] }> = [];
    const removes: string[] = [];
    for (const projectId of projectIds) {
        const key = taskRecordsCacheKey(projectId, workerId, date);
        if (latestDailyRecords) writes.push({ key, data: latestDailyRecords.filter(r => String(r.project_id) === String(projectId)) });
        else removes.push(key);
        removes.push(allTaskRecordsCacheKey(projectId));
    }
    const dailyKey = workerDailyRecordsCacheKey(workerId, date);
    if (latestDailyRecords) writes.push({ key: dailyKey, data: latestDailyRecords });
    else removes.push(dailyKey);
    return { writes, removes };
};
