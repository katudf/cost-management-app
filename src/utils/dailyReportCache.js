import { removeCache, writeCache } from './offlineCache';
import { planDailyRecordCacheRefresh } from './workerAppSelectors';

/**
 * 保存・削除が成功した後に、その日の日報キャッシュを最新の内容（空も含む）で書き直す。
 * @param {number} workerId
 * @param {string} date 'YYYY-MM-DD'
 * @param {Iterable<string|number>} projectIds その日に記録のある（あった）現場
 * @param {object[]|null} latestDailyRecords その日の全現場の実績。null（取り直せなかった）なら、古い内容を残さないよう消す
 */
export const refreshDailyRecordCaches = (workerId, date, projectIds, latestDailyRecords) => {
    const { writes, removes } = planDailyRecordCacheRefresh(workerId, date, projectIds, latestDailyRecords);
    writes.forEach(({ key, data }) => writeCache(key, data));
    removes.forEach(key => removeCache(key));
};
