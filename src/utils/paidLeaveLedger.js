/**
 * 年次有給休暇管理簿（労基則 24 条の 7。docs/specs/paid-leave.md §4.1「管理簿」・第 4 段階）。
 * 画面と Excel で同じものを出すため、組み立てはここにまとめる（DB は読むだけ）。
 *
 * 基準日（付与日）ごとに 1 行:
 * - 付与日数（手での修正を足した日数も）
 * - 取得日（時季）: 基準日から 1 年の間に取った承認済みの有給（半日を含む）。使い始める前に取った日数は別に出す。
 *   今日より後の承認済みは「（予定）」として出し、取得日数には足さない
 * - 基準日から 1 年の期間がほかの付与と重なるときは、同じ取得日が両方の行に出る（年 5 日の数え方と同じ）ので印を付ける
 * - 残日数・時効で消えた日数・退職で消えた日数: get_paid_leave_balances() の今日時点の値（消化は古い付与分から）
 */
import { PAID_LEAVE_GRANT_STATUS, PAID_LEAVE_GRANT_SOURCE, PAID_LEAVE_BALANCE_STATE, PAID_LEAVE_REQUEST_STATUS } from './constants';
import { LEAVE_PART } from './leaveUtils';
import { obligationDeadline, paidLeavePartDays, formatDays } from './paidLeaveUtils';

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const PART_TEXT = { [LEAVE_PART.FULL]: '終日', [LEAVE_PART.AM]: '午前', [LEAVE_PART.PM]: '午後' };

/** 0.5 日単位の足し算（浮動小数の誤差を出さない） */
const sumHalfDays = (values) => values.reduce((sum, v) => sum + Math.round((Number(v) || 0) * 2), 0) / 2;

/** '2026-12-19' → '2026/12/19（土）' */
export const formatLedgerDate = (date) => {
    if (!date) return '';
    const s = String(date).slice(0, 10);
    const [y, m, d] = s.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return `${s.replace(/-/g, '/')}（${WEEKDAYS[dow]}）`;
};

/** 取得日 1 件の表示: '2026/12/19（土）終日' */
export const formatLedgerLeave = (leave) => `${formatLedgerDate(leave.date)}${PART_TEXT[leave.part] || ''}`;

/** 管理簿に出す基準日の年（新しい順）。確定した付与だけ */
export const ledgerYears = (grants) => [...new Set((grants || [])
    .filter(g => g.status === PAID_LEAVE_GRANT_STATUS.CONFIRMED)
    .map(g => Number(String(g.grant_date).slice(0, 4))))]
    .sort((a, b) => b - a);

/**
 * 1 人分の管理簿。
 * @param {{ worker: object, grants: Array, adjustments: Array, balances: Array, requests: Array, today: string, year?: number|null }} params
 *   grants / balances / requests は全員分でもよい（この人の分だけ使う）。year を渡すと、基準日がその年の行だけ。
 *   today より後の取得日は予定（planned）
 * @returns {{ workerId:number, name:string, hireDate:string|null, employmentType:string|null, resignationDate:string|null,
 *   periods: Array<{ grantId:number, grantDate:string, periodEnd:string, expiresOn:string, source:string,
 *     grantedDays:number, adjustedDays:number, totalDays:number, preSystemTakenDays:number,
 *     taken:Array<{ date:string, part:string, days:number, planned:boolean }>, takenDays:number, plannedDays:number,
 *     overlapsOther:boolean,
 *     remainingDays:number|null, state:string|null, expiredDays:number, resignedDays:number, obligationTarget:boolean }> }}
 */
export const buildPaidLeaveLedger = ({ worker, grants, adjustments, balances, requests, today, year = null }) => {
    const adjustmentByGrant = new Map();
    for (const a of adjustments || []) {
        adjustmentByGrant.set(a.grant_id, [...(adjustmentByGrant.get(a.grant_id) || []), a.delta_days]);
    }
    const balanceByGrant = new Map((balances || []).map(b => [b.grant_id, b]));
    const taken = (requests || [])
        .filter(r => r.worker_id === worker.id && r.status === PAID_LEAVE_REQUEST_STATUS.APPROVED)
        .map(r => ({
            date: String(r.leave_date), part: r.part, days: Number(r.days) || paidLeavePartDays(r.part),
            planned: !!today && String(r.leave_date) > today,
        }))
        .sort((a, b) => a.date.localeCompare(b.date) || a.part.localeCompare(b.part));

    const workerGrants = (grants || [])
        .filter(g => g.worker_id === worker.id && g.status === PAID_LEAVE_GRANT_STATUS.CONFIRMED)
        .sort((a, b) => String(a.grant_date).localeCompare(String(b.grant_date)));
    // 期間の重なりは年で絞る前に、その人の全部の付与で見る
    const spans = workerGrants.map(g => ({ id: g.id, from: String(g.grant_date), to: obligationDeadline(String(g.grant_date)) }));
    const overlaps = (span) => spans.some(o => o.id !== span.id && o.from <= span.to && span.from <= o.to);

    const periods = workerGrants
        .filter(g => year === null || Number(String(g.grant_date).slice(0, 4)) === year)
        .map(g => {
            const grantDate = String(g.grant_date);
            const periodEnd = obligationDeadline(grantDate);
            const grantedDays = Number(g.days) || 0;
            const adjustedDays = sumHalfDays(adjustmentByGrant.get(g.id) || []);
            const preSystemTakenDays = Number(g.pre_system_taken_days) || 0;
            const inPeriod = taken.filter(t => t.date >= grantDate && t.date <= periodEnd);
            const done = inPeriod.filter(t => !t.planned);
            const balance = balanceByGrant.get(g.id);
            const remainingDays = balance ? Number(balance.remaining_days) || 0 : null;
            const state = balance?.state ?? null;
            return {
                grantId: g.id,
                grantDate,
                periodEnd,
                expiresOn: String(g.expires_on),
                source: g.source,
                grantedDays,
                adjustedDays,
                totalDays: sumHalfDays([grantedDays, adjustedDays]),
                preSystemTakenDays,
                taken: inPeriod,
                takenDays: sumHalfDays([preSystemTakenDays, ...done.map(t => t.days)]),
                plannedDays: sumHalfDays(inPeriod.filter(t => t.planned).map(t => t.days)),
                overlapsOther: overlaps({ id: g.id, from: grantDate, to: periodEnd }),
                remainingDays,
                state,
                expiredDays: state === PAID_LEAVE_BALANCE_STATE.EXPIRED ? remainingDays : 0,
                resignedDays: state === PAID_LEAVE_BALANCE_STATE.RESIGNED ? remainingDays : 0,
                // 年 5 日の取得義務の対象（10 日以上の付与。§3.7）
                obligationTarget: grantedDays >= 10,
            };
        });

    return {
        workerId: worker.id,
        name: (worker.name || '').trim(),
        hireDate: worker.hireDate || null,
        employmentType: worker.employment_type || null,
        resignationDate: worker.resignation_date ? String(worker.resignation_date).slice(0, 10) : null,
        periods,
    };
};

// ---------- 画面と Excel で同じ表示にするための部品 ----------

export const LEDGER_SOURCE_LABEL = {
    [PAID_LEAVE_GRANT_SOURCE.AUTO]: '自動の案',
    [PAID_LEAVE_GRANT_SOURCE.MANUAL]: '手で追加',
    [PAID_LEAVE_GRANT_SOURCE.MIGRATION]: '移行',
};

export const LEDGER_HEADERS = [
    '基準日\n（付与日）', '年 5 日の\n期限', '有効期限', '区分', '付与日数', '手での\n修正', '取得日数', '取得日（時季）',
    '残日数', '時効で\n消えた日数', '退職で\n消えた日数',
];

/** 期間が重なる付与の注記（区分の下に出す） */
export const LEDGER_OVERLAP_NOTE = '※ ほかの付与と期間が重なり、同じ取得日が両方に出ます';

/** 取得日のセルの中身（1 行 1 日。使い始める前に取った日数は先頭に、今日より後は「（予定）」） */
export const ledgerTakenText = (period) => [
    ...(period.preSystemTakenDays > 0 ? [`使い始める前に ${formatDays(period.preSystemTakenDays)} 日`] : []),
    ...period.taken.map(t => formatLedgerLeave(t) + (t.planned ? '（予定）' : '')),
].join('\n');
