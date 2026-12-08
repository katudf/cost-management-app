// ============================================================
// 配置表: 取得結果と、取得中に起きた変更の突き合わせ（純関数）
// ------------------------------------------------------------
// 期間の配置を取り直している間にも、追加（楽観的な temp- 行 → insert の応答で本物の id）や
// Realtime の変更が届く。取得結果でそのまま置き換えると、取得のクエリより後に確定した変更が
// 画面から消える。取得中に届いた Realtime の変更を取得結果の上に順に当て直し、
// まだ確定していない temp- 行も残す。
// ============================================================

const norm = (v) => (v === undefined || v === null || v === '' ? null : String(v));

/**
 * 同じマス・同じ中身の配置か（null / undefined / '' と、数値 / 文字列の違いは同じとみなす）。
 * 1 つのマスに同じ現場を 2 件置けるので、マス内の順番（assignment_order）も比べる。
 * 仮の行（temp-）は insert と同じ assignment_order を持つ（useAssignmentState の追加・貼り付け・元に戻す）。
 */
export const sameAssignmentSlot = (a, b) =>
    norm(a?.workerId) === norm(b?.workerId)
    && norm(a?.date) === norm(b?.date)
    && norm(a?.projectId) === norm(b?.projectId)
    && norm(a?.title) === norm(b?.title)
    && norm(a?.assignment_order) === norm(b?.assignment_order);

export const isTempAssignment = (a) => String(a?.id).startsWith('temp-');

/**
 * @param {object[]} fetched  今回取得した配置
 * @param {object[]} prev     いまの画面の配置
 * @param {{eventType:'INSERT'|'UPDATE'|'DELETE', new?:object, old?:object}[]} events
 *        取得を始めてから届いた Realtime の変更（届いた順）
 * @returns {object[]} 画面に出す配置
 */
export const mergeFetchedAssignments = (fetched, prev, events = []) => {
    const rows = [...(fetched || [])];
    const pendingTemps = (prev || []).filter(isTempAssignment);
    const indexOf = (id) => rows.findIndex(r => r.id === id);

    for (const ev of events || []) {
        if (ev?.eventType === 'DELETE') {
            const i = indexOf(ev.old?.id);
            if (i !== -1) rows.splice(i, 1);
            continue;
        }
        const row = ev?.new;
        if (!row || row.id == null) continue;
        const i = indexOf(row.id);
        if (i !== -1) {
            rows[i] = row;
        } else if (ev.eventType === 'INSERT' && !pendingTemps.some(t => sameAssignmentSlot(t, row))) {
            // まだ temp- のままの行と同じ追加は、insert の応答が temp- を本物の id に差し替える
            // （UPDATE で画面に無い行は、Realtime の受信処理と同じく足さない）
            rows.push(row);
        }
    }

    // DB の行（取得結果か Realtime の変更）に同じものが無い temp- 行だけを残す
    // （自分の insert も Realtime で届くので、取得のクエリより後に確定した追加は events から戻る）
    const temps = pendingTemps.filter(t => !rows.some(r => sameAssignmentSlot(r, t)));
    return [...rows, ...temps];
};
