import { useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { PROJECT_STATUS } from '../utils/constants';
import { toDateStr } from '../utils/dateUtils';
import { getSiteManagerIds, getSiteManagerSlots, packSiteManagerIds, toSiteManagerColumns } from '../utils/siteManagers';
import { importProjectCore, rollbackImport } from '../utils/projectExcelImport';
import { buildProjectDeleteMessage } from '../utils/projectDeleteImpact';
import { useConfirm } from '../components/ConfirmProvider';
import {
    getNextEstimateSeq, findAvailableBranchNumber, createEstimate, updateEstimate, deleteEstimate,
    buildSaveItemsPayload, saveEstimateItemsV2, syncEstimateToProject, copyEstimateItemsToProjectTasks,
    calcTopSheetTotals,
} from '../supabaseEstimates';
import { errorReason } from '../utils/errorMessage';

export function useProjects({ projects, setProjects, activeProjectId, setActiveProjectId, showToast, workers, setActiveTab }) {
    const { confirm, prompt } = useConfirm();
    // fallbackOrder が常に最新の projects を参照するための ref
    const projectsRef = useRef(projects);
    projectsRef.current = projects;


    const activeProject = useMemo(() => {
        return projects.find(p => p.id === activeProjectId) || projects[0] || {
            id: 'loading', siteName: '読込中...', masterData: [], records: [], progressData: {}
        };
    }, [projects, activeProjectId]);

    const updateLayer = useCallback((updater) => {
        setProjects(prev => prev.map(p =>
            p.id === activeProjectId ? { ...p, ...updater(p) } : p
        ));
    }, [activeProjectId, setProjects]);

    // 指定の現場だけを書き換える（画面を先に書き換えたあと、保存に失敗したら元に戻すのに使う）
    const patchProject = useCallback((id, patch) => {
        setProjects(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
    }, [setProjects]);

    /**
     * 画面を先に書き換えた更新の保存結果を確かめる。
     * 失敗したら rollback で画面を元に戻し、トーストで知らせる（以前は失敗しても画面は成功したように見えた）。
     * @returns {Promise<boolean>} 保存できたら true
     */
    const confirmSaved = useCallback(async (request, label, rollback) => {
        const { error } = await request;
        if (!error) return true;
        console.error(label + 'に失敗しました:', error);
        if (rollback) rollback();
        // 職長・現場管理者の制約（別の端末で先に変更されていたとき）は、理由が分かる文に置き換える
        if (error.code === '23514' && String(error.message).includes('projects_site_managers_')) {
            showToast(label + 'に失敗しました: 担当職長と現場管理者に同じ人は入れられません（現場管理者は上の枠から詰めて入れます）。画面を読み込み直してください。', 'error');
            return false;
        }
        if (error.code === '23505' && String(error.message).includes('projects_project_code_key')) {
            showToast(label + 'に失敗しました: この工事コードはほかの現場で使われています。', 'error');
            return false;
        }
        showToast(label + 'に失敗しました: ' + errorReason(error), 'error');
        return false;
    }, [showToast]);

    const addNewProject = async () => {
        if (projects.some(p => p.siteName === '')) {
            showToast('まだ名前が設定されていない新規現場があります。先に名前を設定してください。', 'error');
            return;
        }
        const nextOrder = projects.length > 0 ? Math.max(...projects.map(p => p.order || 0)) + 1 : 0;
        const tempName = `__NEW_PROJECT__${Date.now()}`;
        const { data, error } = await supabase.from('Projects').insert([{ name: tempName, order: nextOrder, status: PROJECT_STATUS.ESTIMATE, show_on_home: true }]).select();
        if (error) {
            console.error(error); showToast('現場の作成に失敗しました: ' + errorReason(error), 'error');
            return;
        }
        const newProj = data[0];

        setProjects(prev => [...prev, {
            id: newProj.id, order: newProj.order, siteName: '', status: newProj.status || PROJECT_STATUS.ESTIMATE, show_on_home: true, masterData: [], records: [], progressData: {}
        }]);
        setActiveProjectId(newProj.id);
    };

    // Excelから取り込み: 下書き見積 + 予定ステータスの現場を作成する（中核は utils/projectExcelImport.js）
    // 戻り値: 作成した Projects.id（失敗時は null）
    const importProjectFromExcel = async ({ parsed, fileName, customerId, projectName }) => {
        const deps = {
            getNextEstimateSeq, findAvailableBranchNumber, createEstimate, updateEstimate, deleteEstimate,
            buildSaveItemsPayload, saveEstimateItemsV2, syncEstimateToProject, copyEstimateItemsToProjectTasks,
            calcTopSheetTotals,
            fetchProjectOrder: async (id) => {
                const { data, error } = await supabase.from('Projects').select('order').eq('id', id).single();
                if (error) throw error;
                return data?.order ?? null;
            },
            fallbackOrder: () => {
                const list = projectsRef.current;
                return list.length > 0 ? Math.max(...list.map(p => p.order || 0)) + 1 : 0;
            },
            deleteProjectTasks: (id) => supabase.from('ProjectTasks').delete().eq('projectId', id),
            deleteProject: (id) => supabase.from('Projects').delete().eq('id', id),
        };
        try {
            const { projectId, project } = await importProjectCore(deps, { parsed, fileName, customerId, projectName });
            setProjects(prev => [...prev, project]);
            setActiveProjectId(projectId);
            showToast(`「${project.siteName}」を取り込みました（下書き見積を作成）`, 'success');
            return projectId;
        } catch (e) {
            console.error('Excel取り込みエラー:', e);
            const rollbackErrors = await rollbackImport(deps, e.createdIds || {});
            if (rollbackErrors.length > 0) {
                console.error('Excel取り込みロールバック失敗:', rollbackErrors);
                showToast('取り込みに失敗し、一部のデータを元に戻せませんでした（' + rollbackErrors.join(' / ') + '）。管理者に確認してください', 'error');
                return null;
            }
            showToast('取り込みに失敗しました: ' + errorReason(e), 'error');
            return null;
        }
    };

    const removeProject = async (id) => {
        if (projects.length <= 1) {
            showToast("最後の現場は削除できません！", 'error');
            return;
        }
        const target = projects.find(p => p.id === id);
        const siteName = (target?.siteName || '').trim();

        // 一緒に消えるデータの件数（ON DELETE CASCADE で消える承認・協力業者の記録なども含めて DB で数える）
        let impact;
        try {
            const { data, error: impactError } = await supabase.rpc('get_project_delete_impact', { p_project_id: id });
            if (impactError) throw impactError;
            impact = data || {};
        } catch (e) {
            console.error(e);
            showToast('削除するデータの件数を確認できませんでした: ' + errorReason(e), 'error');
            return;
        }

        // 消えるものを件数で示し、現場名を打ち込んでもらってから消す（物理削除で元に戻せないため）
        const typed = await prompt({
            title: '現場の削除',
            message: buildProjectDeleteMessage(siteName, impact),
            placeholder: siteName || '無題の現場',
            confirmText: '削除する',
            // 元に戻せない操作なので、名前の入力用（青）ではなく赤い確認として出す
            variant: 'danger',
        });
        if (typed === null) return;
        if (typed.trim() !== (siteName || '無題の現場')) {
            showToast('現場名が一致しないため、削除しませんでした。', 'error');
            return;
        }

        // 配置・日報・工種などの削除と見積の紐付け解除を1トランザクションで行う（途中で失敗しても何も消えない）
        const { error } = await supabase.rpc('delete_project', { p_project_id: id });
        if (error) {
            console.error(error);
            showToast("削除に失敗しました: " + errorReason(error), 'error');
            return;
        }

        setProjects(prev => prev.filter(p => p.id !== id));
        if (activeProjectId === id) {
            setActiveProjectId(projects.find(p => p.id !== id).id);
            setActiveTab && setActiveTab('dashboard');
        }
        showToast(`「${siteName || '無題の現場'}」を削除しました。`, 'success');
    };

    const handleSiteNameBlur = async (id, newName) => {
        const trimmedName = newName ? newName.trim() : '';
        if (trimmedName === '') return;

        if (projects.some(p => p.id !== id && p.siteName === trimmedName)) {
            showToast('既に同名の現場が存在します。別の名前で登録して下さい。', 'error');
            return;
        }

        const { error } = await supabase.from('Projects').update({ name: trimmedName }).eq('id', id);
        if (error) {
            if (error.code === '23505') {
                showToast('既に同名の現場が存在します。別の名前で登録して下さい。', 'error');
            } else {
                console.error('現場名の更新に失敗しました:', error);
                showToast('現場名の更新に失敗しました: ' + errorReason(error), 'error');
            }
        }
    };

    const handleForemanChange = async (id, workerIdStr) => {
        const workerId = workerIdStr ? Number(workerIdStr) : null;
        const before = projectsRef.current.find(p => p.id === id);
        // 職長と現場管理者は兼任できない（DB の制約 projects_site_managers_distinct_check と同じ）
        if (workerId !== null && getSiteManagerIds(before).includes(workerId)) {
            showToast('この人は現場管理者に入っています。職長にするには、先に現場管理者から外してください。', 'error');
            return;
        }
        patchProject(id, { foreman_worker_id: workerId });
        await confirmSaved(
            supabase.from('Projects').update({ foreman_worker_id: workerId }).eq('id', id),
            '職長の変更',
            () => patchProject(id, { foreman_worker_id: before?.foreman_worker_id ?? null }),
        );
    };

    /**
     * 現場管理者 4 枠を保存する。空いた枠は上に詰め、4 列を 1 回の update で書く
     * （1 列ずつ書くと、途中で上詰めの制約 projects_site_managers_packed_check に引っかかるため）。
     * @param {number} id - 現場 ID
     * @param {(number|string|null)[]} workerIds - 枠の順の作業員 ID（空き枠は null / ''）
     */
    const handleSiteManagersChange = async (id, workerIds) => {
        const before = projectsRef.current.find(p => p.id === id);
        const packed = packSiteManagerIds(workerIds);
        const foremanId = before?.foreman_worker_id ?? null;
        if (foremanId !== null && packed.includes(Number(foremanId))) {
            showToast('担当職長と同じ人は現場管理者に入れられません。', 'error');
            return;
        }
        const columns = toSiteManagerColumns(packed);
        patchProject(id, columns);
        await confirmSaved(
            supabase.from('Projects').update(columns).eq('id', id),
            '現場管理者の変更',
            () => patchProject(id, toSiteManagerColumns(getSiteManagerSlots(before))),
        );
    };

    const handleProjectStatusChange = async (id, newStatus) => {
        const before = projectsRef.current.find(p => p.id === id);
        patchProject(id, { status: newStatus });
        await confirmSaved(
            supabase.from('Projects').update({ status: newStatus }).eq('id', id),
            'ステータスの変更',
            () => patchProject(id, { status: before?.status }),
        );
    };

    const updateProjectVisibilityAndStatus = async (id, newStatus, showOnHome) => {
        const before = projectsRef.current.find(p => p.id === id);
        patchProject(id, { status: newStatus, show_on_home: showOnHome });
        await confirmSaved(
            supabase.from('Projects').update({ status: newStatus, show_on_home: showOnHome }).eq('id', id),
            'ステータスの変更',
            () => patchProject(id, { status: before?.status, show_on_home: before?.show_on_home }),
        );
    };

    const reorderAndMoveProjects = async (draggedId, targetStatus, targetProjectId, position = 'before') => {
        if (!draggedId) return;

        // 1. ローカルの projects を order 順にソートしてコピー（state のオブジェクトは書き換えない）
        const sortedProjects = [...projects].sort((a, b) => (a.order || 0) - (b.order || 0));
        const draggedIndex = sortedProjects.findIndex(p => p.id === draggedId);
        if (draggedIndex === -1) return;

        // ドラッグしたプロジェクトを取り出し、ステータスとホーム表示を変更
        const [original] = sortedProjects.splice(draggedIndex, 1);
        const draggedProject = { ...original, status: targetStatus, show_on_home: true };

        // 挿入インデックスの決定
        let insertIndex = sortedProjects.length;

        if (targetProjectId) {
            // カードの上にドロップされた場合: position が 'after' ならそのカードの直後、'before' なら直前に挿入
            const index = sortedProjects.findIndex(p => p.id === targetProjectId);
            if (index !== -1) {
                insertIndex = position === 'after' ? index + 1 : index;
            }
        } else {
            // カラムの余白にドロップされた場合（末尾への移動）:
            // ドロップ先カラムの「最後のプロジェクト」を探し、その直後に挿入する
            const targetStatusProjects = sortedProjects.filter(p => p.status === targetStatus);
            if (targetStatusProjects.length > 0) {
                const lastTargetProject = targetStatusProjects[targetStatusProjects.length - 1];
                const lastIndex = sortedProjects.findIndex(p => p.id === lastTargetProject.id);
                if (lastIndex !== -1) {
                    insertIndex = lastIndex + 1;
                }
            } else {
                // カラムが空の場合は配列の末尾
                insertIndex = sortedProjects.length;
            }
        }

        // 指定位置に挿入
        sortedProjects.splice(insertIndex, 0, draggedProject);

        // 全体の order を 1 から再構築（画面の表示用。DB では reorder_projects が振り直す）
        const reordered = sortedProjects.map((p, idx) => (p.order === idx + 1 ? p : { ...p, order: idx + 1 }));

        // 楽観的UI更新
        setProjects(reordered);

        // DB の status / order / show_on_home を画面に反映する（他の端末での変更もここで取り込む）
        // 読み込めたら true。失敗の知らせ方は呼び出し元で決める（保存の失敗と二重にトーストを出さない）
        const syncFromDb = async () => {
            const { data, error } = await supabase.from('Projects').select('id, status, order, show_on_home');
            if (error || !data) {
                console.error('現場の並び・ステータスの再取得に失敗しました:', error);
                return false;
            }
            const byId = new Map(data.map(d => [d.id, d]));
            setProjects(prev => prev.map(p => {
                const d = byId.get(p.id);
                return d ? { ...p, status: d.status, order: d.order, show_on_home: d.show_on_home ?? true } : p;
            }));
            return true;
        };

        // 並べ替えと移動は 1 トランザクションで行う。status / show_on_home を変えるのは動かした 1 件だけ
        // （以前は全現場の status を画面の古い値で書き戻していたため、他の端末での変更が戻っていた）
        const { error } = await supabase.rpc('reorder_projects', {
            p_ordered_ids: reordered.map(p => p.id),
            p_moved_id: draggedId,
            p_status: targetStatus,
        });
        const synced = await syncFromDb();
        if (error) {
            console.error('プロジェクトの並び替え・移動の保存に失敗しました:', error);
            // 呼び出し側がエラーのトーストを 1 つだけ出す。画面を DB の状態に戻せなかったときは、その旨も同じ文に入れる
            if (!synced) {
                throw new Error(`${errorReason(error)}（いま画面に出ている並びは保存されていません。画面を再読み込みしてください）`);
            }
            throw error;
        }
        if (!synced) {
            showToast('最新の並び・ステータスを読み込めませんでした。表示が古い可能性があるため、画面を再読み込みしてください。', 'error');
        }
    };

    const handleProjectDateChange = async (id, field, value, label = '工期の変更') => {
        // バリデーション
        if (value) {
            const currentStart = field === 'startDate' ? value : activeProject.startDate;
            const currentEnd = field === 'endDate' ? value : activeProject.endDate;

            if (currentStart && currentEnd && currentStart > currentEnd) {
                showToast('工期設定エラー：終了日は開始日より後の日付を指定してください。', 'error');
                return;
            }
        }

        const before = projectsRef.current.find(p => p.id === id);
        patchProject(id, { [field]: value });
        return confirmSaved(
            supabase.from('Projects').update({ [field]: value }).eq('id', id),
            label,
            () => patchProject(id, { [field]: before?.[field] ?? null }),
        );
    };

    const updateMasterItemLocal = (id, field, value) => {
        updateLayer(p => ({
            masterData: p.masterData.map(m => m.id === id ? { ...m, [field]: value } : m)
        }));
    };

    const saveMasterItemDB = async (dbItemId, updateData) => {
        if (String(dbItemId).startsWith('temp-')) return;
        // 入力中は画面だけを書き換えている（updateMasterItemLocal）ため、失敗時は知らせて入力し直してもらう
        await confirmSaved(supabase.from('ProjectTasks').update(updateData).eq('id', dbItemId), '作業項目の保存');
    };

    const reorderMasterItems = async (newMasterData) => {
        if (!activeProjectId) return;

        const previousMasterData = activeProject.masterData;
        // 1. ローカル状態を先行更新（楽観的UI更新）
        updateLayer(p => ({
            masterData: newMasterData
        }));

        try {
            // 2. 一意性制約の衝突を防ぐため、一時的に order を負の数に退避
            const tempPromises = newMasterData.map((item, idx) =>
                supabase.from('ProjectTasks')
                    .update({ order: -(idx + 1) })
                    .eq('id', item.id)
            );
            const tempResults = await Promise.all(tempPromises);
            const tempError = tempResults.find(r => r.error);
            if (tempError) throw tempError.error;

            // 3. 正しい順序を設定
            const updatePromises = newMasterData.map((item, idx) =>
                supabase.from('ProjectTasks')
                    .update({ order: idx + 1 })
                    .eq('id', item.id)
            );
            const results = await Promise.all(updatePromises);
            
            const errorResult = results.find(r => r.error);
            if (errorResult) {
                throw errorResult.error;
            }
        } catch (error) {
            console.error('仕様項目の並び替えに失敗しました:', error);
            // 画面の並びを元に戻す
            updateLayer(() => ({ masterData: previousMasterData }));
            showToast('並び替えの保存に失敗しました: ' + errorReason(error), 'error');
        }
    };

    const addMasterItem = async () => {
        if (!activeProjectId) return;

        const newItemInfo = {
            projectId: activeProjectId,
            name: '新規作業項目',
            target_hours: 0,
            estimated_amount: 0,
            order: activeProject.masterData.length + 1,
            progress_percentage: 0
        };

        const { data, error } = await supabase.from('ProjectTasks').insert([newItemInfo]).select();
        if (error) {
            console.error(error);
            showToast("項目の追加に失敗しました。", 'error');
            return;
        }

        const dbRec = data[0];
        updateLayer(p => ({
            masterData: [...p.masterData, { id: dbRec.id, task: dbRec.name, target: dbRec.target_hours, estimatedAmount: dbRec.estimated_amount || 0 }],
            progressData: { ...p.progressData, [dbRec.id]: 0 }
        }));
    };

    const removeMasterItem = async (taskId) => {
        const ok = await confirm({
            title: '作業項目の削除',
            message: 'この作業項目を削除すると、紐づく実績データもすべて削除されます。\n本当によろしいですか？',
            confirmText: '削除する',
        });
        if (!ok) return;

        const { error } = await supabase.from('ProjectTasks').delete().eq('id', taskId);
        if (error) {
            console.error(error);
            showToast("項目の削除に失敗しました。", 'error');
            return;
        }

        updateLayer(p => ({
            masterData: p.masterData.filter(m => m.id !== taskId),
            records: p.records.filter(r => r.taskId !== taskId)
        }));
    };

    const saveProgressDB = async (dbItemId, value) => {
        if (String(dbItemId).startsWith('temp-')) return;
        await confirmSaved(supabase.from('ProjectTasks').update({ progress_percentage: value }).eq('id', dbItemId), '進捗の保存');
    };

    const addRecord = async (params = {}) => {
        const initialValues = params.initialValues || {};
        const defaultTaskId = activeProject.masterData[0]?.id;
        
        if (!defaultTaskId && !initialValues.taskId) {
            showToast("先に工事設定で作業項目を登録してください", 'error');
            return;
        }

        // toISOString は UTC のため、日本時間の 0〜9 時に前日の日付になる。ローカル日付を使う
        const date = initialValues.date || toDateStr(new Date());
        const workerName = initialValues.worker || (workers && workers.length > 0 ? workers[0].name : '');
        const taskId = initialValues.taskId || defaultTaskId;
        const hours = initialValues.hours || 0;
        const note = initialValues.note || '';

        const { data, error } = await supabase.from('TaskRecords').insert([{
            project_task_id: taskId,
            project_id: activeProjectId,
            date: date,
            worker_name: workerName,
            hours: hours,
            note: note
        }]).select();

        if (error) {
            console.error(error);
            showToast("日報の追加に失敗しました。", 'error');
            return;
        }

        const dbRec = data[0];
        updateLayer(p => ({
            records: [{ id: dbRec.id, date: dbRec.date, taskId: dbRec.project_task_id, worker: dbRec.worker_name, hours: dbRec.hours, note: dbRec.note }, ...p.records]
        }));
    };

    const removeRecord = async (recordId) => {
        // 承認申請（残業・作業手当）を同じトランザクションで合わせるため、DB 関数で消す
        const ok = await confirmSaved(supabase.rpc('admin_delete_task_record', { p_id: recordId }), '日報の削除');
        if (!ok) return;
        updateLayer(p => ({ records: p.records.filter(r => r.id !== recordId) }));
    };

    const updateRecordField = async (recordId, field, value) => {
        const previous = activeProject.records.find(r => r.id === recordId)?.[field];
        updateLayer(p => ({
            records: p.records.map(r => r.id === recordId ? { ...r, [field]: value } : r)
        }));

        const dbFieldMap = { date: 'date', taskId: 'project_task_id', worker: 'worker_name', hours: 'hours', note: 'note' };
        if (dbFieldMap[field]) {
            // 日付・作業員・作業項目を変えると承認申請（残業・作業手当）の作業員×日付も変わるので、DB 関数で同期する
            await confirmSaved(
                supabase.rpc('admin_update_task_record', { p_id: recordId, p_changes: { [dbFieldMap[field]]: value } }),
                '日報の保存',
                () => updateLayer(p => ({
                    records: p.records.map(r => r.id === recordId ? { ...r, [field]: previous } : r)
                })),
            );
        }
    };

    const addSubcontractorRecord = async () => {
        const newDbRecord = {
            project_id: activeProjectId,
            date: toDateStr(new Date()),
            company_name: '',
            worker_count: 1,
            unit_price: 0,
            worker_name: ''
        };

        const { data, error } = await supabase.from('SubcontractorRecords').insert([newDbRecord]).select();
        if (error) {
            console.error(error);
            showToast('協力業者の追加に失敗しました: ' + errorReason(error), 'error');
            return null;
        }

        updateLayer(p => ({ subcontractors: [...(p.subcontractors || []), data[0]] }));
        return data[0];
    };

    const removeSubcontractorRecord = async (recordId) => {
        const ok = await confirmSaved(supabase.from('SubcontractorRecords').delete().eq('id', recordId), '協力業者の削除');
        if (!ok) return;
        updateLayer(p => ({ subcontractors: (p.subcontractors || []).filter(r => r.id !== recordId) }));
    };

    const updateSubcontractorRecordField = async (recordId, field, value) => {
        const previous = (activeProject.subcontractors || []).find(r => r.id === recordId)?.[field];
        updateLayer(p => ({
            subcontractors: (p.subcontractors || []).map(r => r.id === recordId ? { ...r, [field]: value } : r)
        }));
        return confirmSaved(
            supabase.from('SubcontractorRecords').update({ [field]: value }).eq('id', recordId),
            '協力業者の保存',
            () => updateLayer(p => ({
                subcontractors: (p.subcontractors || []).map(r => r.id === recordId ? { ...r, [field]: previous } : r)
            })),
        );
    };

    return {
        activeProject,
        updateLayer,
        addNewProject,
        importProjectFromExcel,
        removeProject,
        handleSiteNameBlur,
        handleForemanChange,
        handleSiteManagersChange,
        handleProjectStatusChange,
        updateProjectVisibilityAndStatus,
        reorderAndMoveProjects,
        handleProjectDateChange,
        updateMasterItemLocal,
        saveMasterItemDB,
        reorderMasterItems,
        addMasterItem,
        removeMasterItem,
        saveProgressDB,
        addRecord,
        removeRecord,
        updateRecordField,
        addSubcontractorRecord,
        removeSubcontractorRecord,
        updateSubcontractorRecordField
    };
}
