import { useCallback, useEffect, useRef, useState } from 'react';
import { SESSION_KIND } from '../utils/constants';
import { fetchWithCache, getDraftQueue, removeCache } from '../utils/offlineCache';
import { projectStorageKey as projectKeyFor, readJson, readStorage, workerStorageKey as workerKeyFor, writeStorage } from '../utils/safeStorage';
import { assignmentWorkersOf, chooseStaffWorker, freshWorker, selectableWorkersOf } from '../utils/workerAppSelectors';
import { useAuth } from './useAuth';
import { fetchProjectsResult, fetchWorkersDirectoryResult } from './useDailyReport';
import { fetchSystemSettings } from './useSystemSettings';

/**
 * 作業員画面: ログインの種類、起動時の読み込み（名簿・現場・早出の適用開始日）、入力する作業員の決定
 * （docs/specs/worker-daily-report-refactor.md §5.3）。
 * 渡す setter は、読み込みを始めるときに端末の下書きと前回の現場を画面へ戻すためのもの。
 * @param {object} params
 * @param {(value: boolean) => void} params.setIsLoading
 * @param {(queue: object[]) => void} params.setDraftQueue
 * @param {(projectId: string) => void} params.setSelectedProjectId
 */
export function useWorkerSession({ setIsLoading, setDraftQueue, setSelectedProjectId }) {
    const { isAuthenticated, isLoading: isAuthLoading, isPasswordRecovery, signOut, session, currentWorker, sessionKind } = useAuth();
    // 作業員の個人アカウントは本人に固定し、名前選択を出さない（docs/specs/worker-login.md §4.2）
    const isPersonalWorker = sessionKind === SESSION_KIND.PERSONAL_WORKER;
    // 担当者は代理入力。名前選択画面は出さず、入力画面の上の帯で入力する作業員を切り替える
    const isStaff = sessionKind === SESSION_KIND.STAFF;
    // 選んだ作業員・現場の端末保存は、ログインしている人ごとに分ける（別の人のログインに持ち越さない）
    const authUserId = session?.user?.id || '';
    const workerStorageKey = workerKeyFor(authUserId);
    const projectStorageKey = projectKeyFor(authUserId);

    const [workers, setWorkers] = useState([]);
    // 配置表（閲覧専用）用: 管理画面の配置表と同じく「配置表に表示」チェックで判定する（属性は問わない）
    const [assignmentWorkers, setAssignmentWorkers] = useState([]);
    // 名簿の全員（退職者・事務も含む）。残業の承認者の振り分け（名前で照らし合わせる）に使う
    const [workerDirectory, setWorkerDirectory] = useState([]);
    const [projects, setProjects] = useState([]);
    // 早出の新しいルールの適用開始日（system_settings.early_rule_start_date）。null は未設定（08:00 より前はすべて承認不要）
    const [earlyRuleStartDate, setEarlyRuleStartDate] = useState(null);
    const [loggedInWorker, setLoggedInWorker] = useState(null);
    // online イベントなど、描画の外から現在の作業員を参照するため。
    // これを使う effect より先に更新されるよう、このフックを画面の先頭で呼ぶこと
    const loggedInWorkerRef = useRef({ name: null, id: null });
    useEffect(() => {
        loggedInWorkerRef.current = { name: loggedInWorker?.name || null, id: loggedInWorker?.id ?? null };
    }, [loggedInWorker]);

    // 認証が確定してログイン済みになるまでデータ取得を待つ。
    // （未認証のまま実行すると RLS で空の結果が返り、さらに fetchWithCache が
    //   その空データをキャッシュしてしまい、ログイン直後だけでなく再読込後も空になる）
    useEffect(() => {
        if (isAuthLoading || !isAuthenticated) return;
        const init = async () => {
            setIsLoading(true);
            try {
                setDraftQueue(getDraftQueue());

                const savedProjectId = readStorage(projectStorageKey);
                if (savedProjectId) setSelectedProjectId(savedProjectId);

                const { data: wData } = await fetchWithCache('workers', fetchWorkersDirectoryResult);
                // 退職の判定は DB と同じく「退職日が今日以前」（退職予定日の前日までは在籍）
                // 下請け会社の配置行（subcontractor_id あり）・事務・退職者は、日報を入力する人ではないので選べないようにする
                const selectableWorkers = wData ? selectableWorkersOf(wData) : null;
                if (selectableWorkers) setWorkers(selectableWorkers);
                if (wData) setWorkerDirectory(wData);
                if (wData) setAssignmentWorkers(assignmentWorkersOf(wData));

                if (isPersonalWorker) {
                    // 作業員の個人アカウントは本人に固定（?workerId= は無視する）。名簿の最新の内容（名前）に差し替える
                    setLoggedInWorker(freshWorker(wData, currentWorker));
                } else if (isStaff) {
                    // 担当者（代理入力）は名前選択画面を出さず、次の順で入力する作業員を決める:
                    // 管理画面の「日報編集」リンクの ?workerId=<id> → この端末で前回選んだ作業員 → 担当者兼作業員なら本人 → 名簿の先頭
                    const chosen = chooseStaffWorker({
                        workerIdParam: new URLSearchParams(window.location.search).get('workerId'),
                        directory: wData,
                        selectableWorkers,
                        savedWorker: readJson(workerStorageKey),
                        currentWorker,
                    });
                    if (chosen) {
                        setLoggedInWorker(chosen);
                        writeStorage(workerStorageKey, JSON.stringify(chosen));
                    }
                }

                // 現場一覧は金額の列を含まない名簿ビューから読む。以前のキャッシュ（キー 'projects'）は
                // 金額の列を含むので、端末から消す（docs/specs/daily-report-db-hardening.md §4.8）
                removeCache('projects');
                const { data: pData } = await fetchWithCache('projects-directory', fetchProjectsResult);
                if (pData) setProjects(pData);

                // 作業員画面は金額を出さないので時給を使わない。以前のキャッシュを端末から消す
                removeCache('hourly_wage');

                // 早出の適用開始日。system_settings へのアクセスは useSystemSettings.js に集約している。
                // fetchWithCache は {data, error} 形式を期待するため、throw を error に戻して渡す。
                const { data: earlyRuleData } = await fetchWithCache('early-rule-start-date',
                    () => fetchSystemSettings('early_rule_start_date')
                        .then(data => ({ data, error: null }))
                        .catch(error => ({ data: null, error }))
                );
                setEarlyRuleStartDate(earlyRuleData?.early_rule_start_date || null);
            } catch (error) {
                console.error('Initialization error:', error);
            } finally {
                setIsLoading(false);
            }
        };
        init();
    // sessionKind・本人が決まってから作業員を決める（担当者・作業員の情報の取得は isAuthLoading に含まれる）
    }, [isAuthLoading, isAuthenticated, sessionKind, currentWorker?.id, authUserId]);

    /** 担当者（代理入力）が入力する作業員を切り替え、次に開いたときのために覚える */
    const switchWorker = useCallback((worker) => {
        setLoggedInWorker(worker);
        writeStorage(workerStorageKey, JSON.stringify(worker));
    }, [workerStorageKey]);
    /** ログアウトの直前に、画面の作業員を外す */
    const clearWorker = useCallback(() => setLoggedInWorker(null), []);

    return {
        isAuthLoading, isAuthenticated, isPasswordRecovery, signOut, sessionKind, currentWorker, authUserId,
        isPersonalWorker, isStaff, projectStorageKey,
        workers, assignmentWorkers, workerDirectory, projects, earlyRuleStartDate,
        loggedInWorker, loggedInWorkerRef, switchWorker, clearWorker,
    };
}
