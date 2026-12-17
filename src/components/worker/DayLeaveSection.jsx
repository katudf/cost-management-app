import React, { useEffect, useMemo, useState } from 'react';
import { CalendarOff, AlertCircle, WifiOff, ChevronRight } from 'lucide-react';
import { fetchWorkerDayLeave } from '../../hooks/useWorkerLeave';
import { fetchPaidLeaveRequests } from '../../hooks/usePaidLeave';
import { parseLeaveTitle, LEAVE_KIND, getLeaveConflictWarnings } from '../../utils/leaveUtils';
import { visibleRejectedRequests } from '../../utils/paidLeaveUtils';
import { isLeaveDateEditable, requestForLeaveRow, LEAVE_ITEM_STATUS_LABEL, formatLeaveRange } from '../../utils/leaveScreenUtils';
import { todayInJapan } from '../../utils/resignation';
import { PAID_LEAVE_REQUEST_STATUS } from '../../utils/constants';

/**
 * 日報画面の「この日の休み」の 1 行（docs/specs/paid-leave.md §11 G4）。
 * 入力は「休み」画面に移した。ここはその日の休みと申請の状態を見せ、「休み」画面をその日で開くボタンだけを出す。
 * 休みと作業時間の食い違いの警告と、却下の表示はここに残す（作業時間が分かるのは日報の画面だけのため）。
 * 期間でまとめて入れた有給の日は「12/24(水)〜12/29(月) の一部」と添える（§12 C9）。
 *
 * @param {object} props
 * @param {{ id: number, name: string }} props.worker 入力する作業員（代理入力中はその作業員）
 * @param {string} props.date 'YYYY-MM-DD'
 * @param {boolean} props.isOnline
 * @param {Array} props.records その日の作業実績（全現場の TaskRecords）
 * @param {boolean} props.unrestricted 事務・管理者（日付の範囲を制限しない）
 * @param {number} [props.refreshKey] 変わったら読み直す（「休み」画面を閉じたとき）
 * @param {(date: string) => void} props.onOpen 「休み」画面をその日で開く
 */
const DayLeaveSection = ({ worker, date, isOnline, records, unrestricted, refreshKey = 0, onOpen }) => {
    const [state, setState] = useState({ key: null, rows: [], requests: [], groupRange: null, failed: false });
    // 読み込みに失敗したときの「再読み込み」
    const [retryKey, setRetryKey] = useState(0);
    const workerId = worker?.id;
    const targetKey = workerId && date ? `${workerId}|${date}|${refreshKey}|${retryKey}` : '';

    useEffect(() => {
        if (!targetKey || !isOnline) return undefined;
        let active = true;
        Promise.all([
            fetchWorkerDayLeave(workerId, date),
            fetchPaidLeaveRequests({
                workerId, from: date, to: date,
                statuses: [PAID_LEAVE_REQUEST_STATUS.PENDING, PAID_LEAVE_REQUEST_STATUS.APPROVED, PAID_LEAVE_REQUEST_STATUS.REJECTED],
            }).catch(error => {
                console.error('有給の申請の取得エラー:', error);
                return [];
            }),
        ]).then(async ([rows, requests]) => {
            // 期間でまとめて入れた有給なら、まとまりの最初と最後の日（読めなくても 1 行は出す）
            const groupId = requests.find(r => r.group_id
                && [PAID_LEAVE_REQUEST_STATUS.PENDING, PAID_LEAVE_REQUEST_STATUS.APPROVED].includes(r.status))?.group_id;
            let groupRange = null;
            if (groupId) {
                const members = await fetchPaidLeaveRequests({ groupId }).catch(error => {
                    console.error('まとめた有給の取得エラー:', error);
                    return [];
                });
                const dates = members.map(m => m.leave_date).sort();
                if (dates.length >= 2) groupRange = { from: dates[0], to: dates[dates.length - 1] };
            }
            if (active) setState({ key: targetKey, rows, requests, groupRange, failed: false });
        }).catch(error => {
            console.error('Day leave load error:', error);
            if (active) setState({ key: targetKey, rows: [], requests: [], groupRange: null, failed: true });
        });
        return () => { active = false; };
    }, [targetKey, isOnline, workerId, date]);

    const loaded = state.key === targetKey;
    const rows = loaded ? state.rows : [];
    const requests = loaded ? state.requests : [];
    const conflictWarnings = useMemo(() => getLeaveConflictWarnings(rows, records), [rows, records]);
    const rejected = visibleRejectedRequests(requests);
    const editable = isLeaveDateEditable(date, todayInJapan(), unrestricted);

    const summary = rows.length === 0 ? 'なし' : rows.map(r => {
        const parsed = parseLeaveTitle(r.title);
        if (parsed?.kind !== LEAVE_KIND.PAID) return r.title;
        const req = requestForLeaveRow({ ...r, date }, requests);
        return `${r.title} ${LEAVE_ITEM_STATUS_LABEL[req ? req.status : 'no_request']}`;
    }).join('・');

    return (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm px-4 py-3 mb-2 flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <CalendarOff className="shrink-0 w-5 h-5 text-amber-500" aria-hidden="true" />
                <span className="font-bold text-sm text-slate-700">この日の休み：</span>
                <span className={`text-sm font-bold ${rows.length > 0 ? 'text-amber-700' : 'text-slate-500'}`}>
                    {!isOnline ? '未確認' : !loaded ? '読み込み中' : state.failed ? '読み込めませんでした' : summary}
                </span>
                {isOnline && loaded && state.groupRange && (
                    <span className="text-xs font-bold text-slate-500">（{formatLeaveRange(state.groupRange.from, state.groupRange.to)} の一部）</span>
                )}
                {isOnline && editable && (
                    <button type="button" onClick={() => onOpen(date)}
                        className="ml-auto h-9 px-3 rounded-lg text-sm font-bold text-amber-700 bg-amber-50 border border-amber-200 flex items-center gap-1 active:scale-95 transition">
                        {rows.length > 0 ? '休みの画面で直す' : '休みを入れる'} <ChevronRight size={16} aria-hidden="true" />
                    </button>
                )}
            </div>
            {!isOnline && (
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
                    <WifiOff size={14} className="shrink-0" aria-hidden="true" /> オフライン中は休みの確認・入力ができません。
                </div>
            )}
            {isOnline && loaded && state.failed && (
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    <span>休みを読み込めませんでした。</span>
                    <button type="button" onClick={() => setRetryKey(k => k + 1)}
                        className="px-2 py-1 rounded-md bg-white border border-red-200">再読み込み</button>
                </div>
            )}
            {isOnline && !editable && (
                <div className="text-xs font-bold text-slate-500">この日は休みの画面から直せません。事務所に連絡してください。</div>
            )}
            {rejected.map(r => {
                const why = (r.steps || []).find(s => s.comment)?.comment;
                return (
                    <div key={r.id} className="text-[11px] font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                        この日の有給は却下されました{why ? `（理由：${why}）` : ''}。
                    </div>
                );
            })}
            {conflictWarnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex flex-col gap-1">
                    {conflictWarnings.map(w => (
                        <div key={w} className="flex items-start gap-1.5 text-[11px] font-bold text-amber-700">
                            <AlertCircle size={12} className="shrink-0 mt-0.5" aria-hidden="true" /> {w}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default DayLeaveSection;
