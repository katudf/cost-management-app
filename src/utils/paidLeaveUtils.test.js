import { describe, it, expect } from 'vitest';
import {
    addMonths, addDays, defaultExpiresOn, obligationDeadline, grantTier, grantDaysFor,
    scheduledGrantDate, buildGrantProposals, summarizeBalances, formatDays, groupObligations, isValidLeaveDays,
    describeApprovalProgress, canSelfCancel, paidLeavePartDays,
    isShortForApproval, canSubmitPaidLeaveRequest, visibleRejectedRequests,
    paidLeaveTitle, buildPendingLeaveLookup, describePaidLeaveApprovers, collectObligationAlerts,
} from './paidLeaveUtils';
import { EMPLOYMENT_TYPE } from './constants';

const regular = { id: 1, hireDate: '2020-04-01', employment_type: EMPLOYMENT_TYPE.REGULAR, paid_leave_eligible: true };

describe('日付', () => {
    it('月末は月末にそろえる', () => {
        expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
        expect(addMonths('2027-08-31', 6)).toBe('2028-02-29');
        expect(addMonths('2026-01-15', -2)).toBe('2025-11-15');
        expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    });

    it('有効期限は 2 年後の前日、年 5 日の期限は 1 年後の前日', () => {
        expect(defaultExpiresOn('2024-04-01')).toBe('2026-03-31');
        expect(obligationDeadline('2024-04-01')).toBe('2025-03-31');
    });
});

describe('grantTier / grantDaysFor', () => {
    it('正社員・役員は通常の表', () => {
        expect(grantTier(regular)).toBe('full');
        expect(grantTier({ employment_type: EMPLOYMENT_TYPE.OFFICER })).toBe('full');
    });

    it('パートは週 30 時間以上か週 5 日以上なら通常、それ以外は週の日数で比例付与', () => {
        const part = (days, hours = null) => ({ employment_type: EMPLOYMENT_TYPE.PART_TIME, weekly_work_days: days, weekly_work_hours: hours });
        expect(grantTier(part(3, 30))).toBe('full');
        expect(grantTier(part(5))).toBe('full');
        expect(grantTier(part(4, 29))).toBe(4);
        expect(grantTier(part(2.5))).toBe(2);
        expect(grantTier(part(1))).toBe(1);
        expect(grantTier(part(0.5))).toBeNull();
        expect(grantTier(part(null))).toBeNull();
        expect(grantTier({ employment_type: null })).toBeNull();
    });

    it('勤続 0.5 年から 6.5 年以上まで', () => {
        expect([0, 1, 2, 3, 4, 5, 6, 9].map(i => grantDaysFor('full', i))).toEqual([10, 11, 12, 14, 16, 18, 20, 20]);
        expect([0, 6].map(i => grantDaysFor(4, i))).toEqual([7, 15]);
        expect([0, 6].map(i => grantDaysFor(1, i))).toEqual([1, 3]);
    });

    it('付与日は入社 6 か月後から 1 年ごと', () => {
        expect(scheduledGrantDate('2020-04-01', 0)).toBe('2020-10-01');
        expect(scheduledGrantDate('2020-04-01', 6)).toBe('2026-10-01');
    });
});

describe('buildGrantProposals', () => {
    it('記録がない人は最新の付与日 1 つだけ（勤続に応じた日数）', () => {
        const { proposals, problem } = buildGrantProposals(regular, [], '2026-09-15');
        expect(problem).toBeNull();
        // 2026-10-01 は 30 日以内なので案に入る（勤続 6.5 年 → 20 日）
        expect(proposals.map(p => [p.grantDate, p.days])).toEqual([['2026-10-01', 20]]);
        expect(proposals[0].basis.tenure_months).toBe(78);
    });

    it('記録した最後の付与日より後の、来ている付与日をすべて出す', () => {
        const grants = [{ worker_id: 1, grant_date: '2024-10-01' }];
        const { proposals } = buildGrantProposals(regular, grants, '2026-09-15');
        expect(proposals.map(p => p.grantDate)).toEqual(['2025-10-01', '2026-10-01']);
    });

    it('外した付与も記録として数え、案を出し直さない', () => {
        const grants = [{ worker_id: 1, grant_date: '2025-10-01', status: 'excluded' }];
        expect(buildGrantProposals(regular, grants, '2026-08-01').proposals).toEqual([]);
    });

    it('6 か月ちょうどで初回（30 日より先は出さない）', () => {
        const w = { ...regular, hireDate: '2026-04-01' };
        expect(buildGrantProposals(w, [], '2026-08-31').proposals).toEqual([]);
        expect(buildGrantProposals(w, [], '2026-09-01').proposals.map(p => [p.grantDate, p.days])).toEqual([['2026-10-01', 10]]);
    });

    it('対象外・下請け・退職済みは出さず、足りない情報は理由を返す', () => {
        expect(buildGrantProposals({ ...regular, paid_leave_eligible: false }, [], '2026-09-15').proposals).toEqual([]);
        expect(buildGrantProposals({ ...regular, subcontractor_id: 3 }, [], '2026-09-15').proposals).toEqual([]);
        expect(buildGrantProposals({ ...regular, resignation_date: '2026-09-01' }, [], '2026-09-15').proposals).toEqual([]);
        expect(buildGrantProposals({ ...regular, hireDate: null }, [], '2026-09-15').problem).toBe('hire_date');
        expect(buildGrantProposals({ ...regular, employment_type: null }, [], '2026-09-15').problem).toBe('employment_type');
        expect(buildGrantProposals({ ...regular, employment_type: EMPLOYMENT_TYPE.PART_TIME }, [], '2026-09-15').problem).toBe('weekly_days');
    });

    it('退職日以後の付与日は出さない', () => {
        // 記録がなければ退職日より前の最新の付与日（2025-10-01）を出し、2026-10-01 は出さない
        expect(buildGrantProposals({ ...regular, resignation_date: '2026-09-20' }, [], '2026-09-15').proposals.map(p => p.grantDate))
            .toEqual(['2025-10-01']);
        const grants = [{ worker_id: 1, grant_date: '2025-10-01' }];
        expect(buildGrantProposals({ ...regular, resignation_date: '2026-09-20' }, grants, '2026-09-15').proposals).toEqual([]);
        expect(buildGrantProposals({ ...regular, resignation_date: '2026-10-02' }, [], '2026-09-15').proposals.map(p => p.grantDate))
            .toEqual(['2026-10-01']);
    });

    it('パートの比例付与', () => {
        const part = { ...regular, employment_type: EMPLOYMENT_TYPE.PART_TIME, weekly_work_days: 3, weekly_work_hours: 20 };
        expect(buildGrantProposals(part, [], '2026-09-15').proposals[0].days).toBe(11);
    });
});

describe('summarizeBalances', () => {
    it('使える残り・次に失効する分・時効・退職で消えた分をまとめる', () => {
        const rows = [
            { worker_id: 1, expires_on: '2026-03-31', remaining_days: '2.5', state: 'active' },
            { worker_id: 1, expires_on: '2027-03-31', remaining_days: '11.0', state: 'active' },
            { worker_id: 1, expires_on: '2025-03-31', remaining_days: '3.0', state: 'expired' },
            { worker_id: 2, expires_on: '2027-01-01', remaining_days: '8.0', state: 'resigned' },
            { worker_id: 2, expires_on: '2028-01-01', remaining_days: '5.0', state: 'future' },
        ];
        const s = summarizeBalances(rows);
        expect(s.get(1)).toEqual({ remaining: 13.5, nextExpiry: { date: '2026-03-31', days: 2.5 }, expired: 3, resigned: 0 });
        expect(s.get(2)).toEqual({ remaining: 0, nextExpiry: null, expired: 0, resigned: 8 });
    });

    it('年 5 日は社員ごとに期限の早い順', () => {
        const g = groupObligations([
            { worker_id: 1, deadline: '2027-03-31' }, { worker_id: 1, deadline: '2026-09-30' }, { worker_id: 2, deadline: '2026-12-31' },
        ]);
        expect(g.get(1).map(o => o.deadline)).toEqual(['2026-09-30', '2027-03-31']);
        expect(g.get(2)).toHaveLength(1);
    });

    it('0.5 日単位の判定', () => {
        expect([0, 0.5, 10].every(isValidLeaveDays)).toBe(true);
        expect([-1, 0.3, NaN].some(isValidLeaveDays)).toBe(false);
    });

    it('日数の表示', () => {
        expect(formatDays(10)).toBe('10');
        expect(formatDays('1.50')).toBe('1.5');
    });
});

describe('申請の表示', () => {
    const names = new Map([[2, '鈴木 次郎'], [5, '五郎']]);
    const steps = [{ step: 1, approver_worker_id: 2 }, { step: 2, approver_worker_id: 5 }];

    it('承認待ちの段と承認者を出す', () => {
        expect(describeApprovalProgress({ status: 'pending', current_step: 2, steps }, names)).toBe('2/2 段目：五郎の承認待ち');
        expect(describeApprovalProgress({ status: 'pending', current_step: 1, steps: [{ step: 1, approver_worker_id: null }] }, names))
            .toBe('事務・管理者の承認待ち');
        expect(describeApprovalProgress({ status: 'approved', current_step: null, steps }, names)).toBe('');
    });

    it('本人が取り消せるのは承認済みで取得日が今日より後', () => {
        expect(canSelfCancel({ status: 'approved', leave_date: '2026-12-16' }, '2026-12-15')).toBe(true);
        expect(canSelfCancel({ status: 'approved', leave_date: '2026-12-15' }, '2026-12-15')).toBe(false);
        expect(canSelfCancel({ status: 'pending', leave_date: '2026-12-20' }, '2026-12-15')).toBe(false);
    });

    it('時間帯の日数', () => {
        expect([paidLeavePartDays('full'), paidLeavePartDays('am'), paidLeavePartDays('pm')]).toEqual([1, 0.5, 0.5]);
    });
});

describe('申請の判定', () => {
    it('残日数不足の承認待ち', () => {
        expect(isShortForApproval({ insufficient_balance: false, available_days: 1, days: 1 })).toBe(false);
        expect(isShortForApproval({ insufficient_balance: false, available_days: 0.5, days: 1 })).toBe(true);
        expect(isShortForApproval({ insufficient_balance: true, available_days: 5, days: 1 })).toBe(true);
    });

    it('事前の申請を送れるのは、日付があり、残りが足りる（まだ分からない）とき', () => {
        expect(canSubmitPaidLeaveRequest({ date: '', part: 'full', available: 5, busy: false })).toBe(false);
        expect(canSubmitPaidLeaveRequest({ date: '2026-12-20', part: 'full', available: 5, busy: true })).toBe(false);
        expect(canSubmitPaidLeaveRequest({ date: '2026-12-20', part: 'full', available: 0.5, busy: false })).toBe(false);
        expect(canSubmitPaidLeaveRequest({ date: '2026-12-20', part: 'am', available: 0.5, busy: false })).toBe(true);
        expect(canSubmitPaidLeaveRequest({ date: '2026-12-20', part: 'full', available: null, busy: false })).toBe(true);
    });

    it('入れ直した時間帯の却下は日報に出さない', () => {
        const rejectedAm = { id: 1, status: 'rejected', part: 'am' };
        expect(visibleRejectedRequests([rejectedAm])).toEqual([rejectedAm]);
        expect(visibleRejectedRequests([rejectedAm, { id: 2, status: 'pending', part: 'am' }])).toEqual([]);
        expect(visibleRejectedRequests([rejectedAm, { id: 2, status: 'approved', part: 'full' }])).toEqual([]);
        expect(visibleRejectedRequests([rejectedAm, { id: 2, status: 'pending', part: 'pm' }])).toEqual([rejectedAm]);
    });
});

describe('配置表に重ねる承認待ちの有給', () => {
    const names = new Map([[2, '鈴木'], [9, '五郎']]);
    const pending = (over) => ({
        id: 1, worker_id: 5, leave_date: '2026-12-19', part: 'full', status: 'pending', assignment_id: null,
        current_step: 1, steps: [{ step: 1, approver_worker_id: 2 }, { step: 2, approver_worker_id: 9 }], ...over,
    });

    it('時間帯から配置表の title を作る', () => {
        expect(paidLeaveTitle('full')).toBe('有給');
        expect(paidLeaveTitle('am')).toBe('有給(午前)');
        expect(paidLeaveTitle('pm')).toBe('有給(午後)');
    });

    it('行のない事前の申請はセルごとに「有給（申請中）」として出す', () => {
        const { ghosts, byAssignment } = buildPendingLeaveLookup([pending(), pending({ id: 2, part: 'pm', leave_date: '2026-12-20' })], names);
        expect(byAssignment.size).toBe(0);
        expect(ghosts['5_2026-12-19']).toEqual([{ key: 'pending-1', title: '有給（申請中）', tooltip: '有給（申請中）：1/2 段目：鈴木の承認待ち' }]);
        expect(ghosts['5_2026-12-20'][0].title).toBe('有給(午後)（申請中）');
    });

    it('配置表の行がある申請は行の id で引ける', () => {
        const { ghosts, byAssignment } = buildPendingLeaveLookup([pending({ assignment_id: 77, current_step: 2 })], names);
        expect(Object.keys(ghosts)).toHaveLength(0);
        expect(byAssignment.get(77).tooltip).toBe('有給（申請中）：2/2 段目：五郎の承認待ち');
    });

    it('承認待ちでないものは出さない', () => {
        const { ghosts, byAssignment } = buildPendingLeaveLookup([pending({ status: 'approved' }), pending({ status: 'withdrawn', assignment_id: 3 })], names);
        expect(Object.keys(ghosts)).toHaveLength(0);
        expect(byAssignment.size).toBe(0);
    });

    it('承認者の流れを文にする（下の段から・承認者なし）', () => {
        expect(describePaidLeaveApprovers([{ step: 2, approver_worker_id: 9 }, { step: 1, approver_worker_id: 2 }], names)).toBe('承認者：鈴木 → 五郎');
        expect(describePaidLeaveApprovers([{ step: 1, approver_worker_id: 3 }], names)).toBe('承認者：社員 #3');
        expect(describePaidLeaveApprovers([], names)).toBe('承認者なし：事務・管理者が決めます');
    });
});

describe('ホームの年 5 日の知らせ', () => {
    const names = new Map([[1, '佐藤'], [2, '鈴木'], [3, '田中']]);
    const rows = [
        { worker_id: 1, grant_date: '2026-03-11', deadline: '2027-03-10', taken_days: 2, shortfall_days: 3 },
        { worker_id: 2, grant_date: '2026-01-01', deadline: '2026-12-31', taken_days: 0, shortfall_days: 5 },
        { worker_id: 3, grant_date: '2026-10-01', deadline: '2027-09-30', taken_days: 0, shortfall_days: 5 },
        { worker_id: 1, grant_date: '2025-04-01', deadline: '2026-03-31', taken_days: 5, shortfall_days: 0 },
        { worker_id: 3, grant_date: '2025-10-01', deadline: '2026-09-30', taken_days: 1, shortfall_days: 4 },
    ];

    it('期限まで指定の月数を切った足りない人だけを、期限の近い順に', () => {
        const result = collectObligationAlerts(rows, '2026-12-16', 3, names);
        expect(result.map(r => [r.workerName, r.deadline])).toEqual([
            ['田中', '2026-09-30'],
            ['鈴木', '2026-12-31'],
            ['佐藤', '2027-03-10'],
        ]);
        expect(result[2]).toMatchObject({ takenDays: 2, shortfallDays: 3 });
    });

    it('月数が短ければ遠い期限は出さない', () => {
        expect(collectObligationAlerts(rows, '2026-12-16', 1, names).map(r => r.workerId)).toEqual([3, 2]);
    });

    it('記録がなければ空', () => {
        expect(collectObligationAlerts(null, '2026-12-16', 3, names)).toEqual([]);
    });
});
