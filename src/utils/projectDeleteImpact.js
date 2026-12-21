// ============================================================
// 現場の削除確認に出す「一緒に消えるデータ」の一覧
// ------------------------------------------------------------
// 件数は DB 関数 get_project_delete_impact が返す（ON DELETE CASCADE で消えるものを含む）。
// ============================================================

/** 消えるデータ（表示順）。キーは get_project_delete_impact の戻り値と同じ */
export const PROJECT_DELETE_IMPACT_ITEMS = [
    { key: 'task_records', label: '日報' },
    { key: 'assignments', label: '配置' },
    { key: 'project_tasks', label: '作業項目' },
    { key: 'overtime_approvals', label: '残業の申請・承認' },
    { key: 'work_allowance_approvals', label: '作業手当の申請・承認' },
    { key: 'subcontractor_records', label: '協力業者の記録' },
    { key: 'subcontract_contracts', label: '協力業者の契約' },
    { key: 'worker_daily_departures', label: '会社出発時間' },
    { key: 'assignment_cell_comments', label: '配置表のコメント' },
    { key: 'project_suspensions', label: '休工期間' },
];

/**
 * 削除確認の本文を作る。
 * @param {string} siteName 現場名（空なら「無題の現場」）
 * @param {Record<string, number>} impact get_project_delete_impact の戻り値
 * @returns {string} 改行区切りの本文（PromptModal は whitespace-pre-line で表示する）
 */
export const buildProjectDeleteMessage = (siteName, impact = {}) => {
    const name = siteName || '無題の現場';
    const n = (key) => Number(impact?.[key]) || 0;
    const lines = [
        `「${name}」を削除すると、次のデータも一緒に消え、元に戻せません。`,
        ...PROJECT_DELETE_IMPACT_ITEMS
            // 日報・配置・作業項目は 0 件でも出す（消えるものが無いことも確かめられるように）
            .filter(({ key }, idx) => idx < 3 || n(key) > 0)
            .map(({ key, label }) => `・${label} ${n(key)} 件`),
    ];
    if (n('linked_estimates') > 0) {
        lines.push(`（見積 ${n('linked_estimates')} 件は消えず、この現場との紐付けだけが外れます）`);
    }
    if (n('linked_purchase_records') > 0) {
        lines.push(`（旧仕入帳の仕入 ${n('linked_purchase_records')} 件は消えず、この現場との紐付けだけが外れます）`);
    }
    if (n('linked_supplier_ledger_entries') > 0) {
        lines.push(`（仕入先台帳の ${n('linked_supplier_ledger_entries')} 行は消えず、この現場との紐付けだけが外れます）`);
    }
    const hasRecords = ['task_records', 'overtime_approvals', 'work_allowance_approvals', 'subcontractor_records', 'subcontract_contracts']
        .some(key => n(key) > 0);
    if (hasRecords) {
        lines.push('', '日報や協力業者の記録が残っている現場は、削除せず「完了」にして非表示にすることをおすすめします（給与や原価の根拠が残ります）。');
    }
    lines.push('', '削除する場合は、確認のため現場名を入力してください。');
    return lines.join('\n');
};
