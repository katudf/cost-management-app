import { describe, it, expect } from 'vitest';
import { buildPaidLeaveLedger, ledgerYears, formatLedgerDate, formatLedgerLeave, ledgerTakenText } from './paidLeaveLedger';

const TODAY = '2026-12-16';
const worker = { id: 1, name: ' 田中 太郎 ', hireDate: '2020-10-01', employment_type: 'regular', resignation_date: null };
const grants = [
    { id: 10, worker_id: 1, grant_date: '2025-04-01', expires_on: '2027-03-31', days: 11, source: 'auto', status: 'confirmed', pre_system_taken_days: 2 },
    { id: 11, worker_id: 1, grant_date: '2026-04-01', expires_on: '2028-03-31', days: 12, source: 'auto', status: 'confirmed', pre_system_taken_days: 0 },
    { id: 12, worker_id: 1, grant_date: '2024-04-01', expires_on: '2026-03-31', days: 10, source: 'migration', status: 'confirmed', pre_system_taken_days: 0 },
    { id: 13, worker_id: 1, grant_date: '2027-04-01', expires_on: '2029-03-31', days: 13, source: 'auto', status: 'excluded', pre_system_taken_days: 0 },
    { id: 20, worker_id: 2, grant_date: '2026-04-01', expires_on: '2028-03-31', days: 10, source: 'auto', status: 'confirmed', pre_system_taken_days: 0 },
];
const adjustments = [{ grant_id: 11, delta_days: -1 }, { grant_id: 11, delta_days: 0.5 }];
const balances = [
    { grant_id: 10, remaining_days: 5, state: 'active' },
    { grant_id: 11, remaining_days: 10.5, state: 'active' },
    { grant_id: 12, remaining_days: 3, state: 'expired' },
];
const requests = [
    { worker_id: 1, leave_date: '2026-03-31', part: 'full', days: 1, status: 'approved' },
    { worker_id: 1, leave_date: '2026-04-01', part: 'pm', days: 0.5, status: 'approved' },
    { worker_id: 1, leave_date: '2026-04-01', part: 'am', days: 0.5, status: 'approved' },
    { worker_id: 1, leave_date: '2026-05-10', part: 'full', days: 1, status: 'cancelled' },
    { worker_id: 1, leave_date: '2026-06-10', part: 'full', days: 1, status: 'pending' },
    { worker_id: 2, leave_date: '2026-06-11', part: 'full', days: 1, status: 'approved' },
    { worker_id: 1, leave_date: '2026-12-25', part: 'full', days: 1, status: 'approved' },
];

describe('年次有給休暇管理簿', () => {
    it('基準日の古い順に、確定した付与だけを並べる', () => {
        const ledger = buildPaidLeaveLedger({ worker, grants, adjustments, balances, requests, today: TODAY });
        expect(ledger.name).toBe('田中 太郎');
        expect(ledger.periods.map(p => p.grantDate)).toEqual(['2024-04-01', '2025-04-01', '2026-04-01']);
    });

    it('取得日は基準日から 1 年の間の承認済みだけ（取り消し・承認待ち・他人は入れない）', () => {
        const [, p2025, p2026] = buildPaidLeaveLedger({ worker, grants, adjustments, balances, requests, today: TODAY }).periods;
        expect(p2025.periodEnd).toBe('2026-03-31');
        expect(p2025.taken.map(formatLedgerLeave)).toEqual(['2026/03/31（火）終日']);
        // 使い始める前の 2 日を足す
        expect(p2025.takenDays).toBe(3);
        expect(p2026.taken.map(formatLedgerLeave)).toEqual(['2026/04/01（水）午前', '2026/04/01（水）午後', '2026/12/25（金）終日']);
        // 今日より後は予定: 取得日数に入れない
        expect(p2026.taken.map(t => t.planned)).toEqual([false, false, true]);
        expect(p2026).toMatchObject({ takenDays: 1, plannedDays: 1 });
        expect(ledgerTakenText(p2026)).toBe('2026/04/01（水）午前\n2026/04/01（水）午後\n2026/12/25（金）終日（予定）');
    });

    it('基準日から 1 年の期間がほかの付与と重なる行に印を付ける（年で絞っても全部の付与で見る）', () => {
        const extra = [...grants, { id: 14, worker_id: 1, grant_date: '2026-10-01', expires_on: '2028-09-30', days: 5, source: 'manual', status: 'confirmed' }];
        const periods = buildPaidLeaveLedger({ worker, grants: extra, adjustments, balances, requests, today: TODAY }).periods;
        expect(periods.map(p => [p.grantId, p.overlapsOther])).toEqual([[12, false], [10, false], [11, true], [14, true]]);
        expect(buildPaidLeaveLedger({ worker, grants: extra, adjustments, balances, requests, today: TODAY, year: 2026 }).periods.every(p => p.overlapsOther)).toBe(true);
    });

    it('付与日数は手での修正を足し、残りと消えた日数は今日時点の残日数から', () => {
        const [p2024, p2025, p2026] = buildPaidLeaveLedger({ worker, grants, adjustments, balances, requests, today: TODAY }).periods;
        expect(p2026).toMatchObject({ grantedDays: 12, adjustedDays: -0.5, totalDays: 11.5, remainingDays: 10.5, expiredDays: 0, resignedDays: 0 });
        expect(p2024).toMatchObject({ remainingDays: 3, state: 'expired', expiredDays: 3, resignedDays: 0, source: 'migration' });
        expect(p2025.obligationTarget).toBe(true);
    });

    it('退職で消えた日数', () => {
        const ledger = buildPaidLeaveLedger({
            worker: { ...worker, resignation_date: '2026-09-30' }, grants, adjustments,
            balances: [{ grant_id: 11, remaining_days: 7, state: 'resigned' }], requests, today: TODAY,
        });
        expect(ledger.resignationDate).toBe('2026-09-30');
        const p2026 = ledger.periods.find(p => p.grantId === 11);
        expect(p2026).toMatchObject({ resignedDays: 7, expiredDays: 0 });
        // 残日数の記録が無い付与分は空欄
        expect(ledger.periods.find(p => p.grantId === 10).remainingDays).toBeNull();
    });

    it('年で絞る・年の一覧は確定した付与の基準日から新しい順', () => {
        expect(buildPaidLeaveLedger({ worker, grants, adjustments, balances, requests, today: TODAY, year: 2025 }).periods.map(p => p.grantId)).toEqual([10]);
        expect(ledgerYears(grants)).toEqual([2026, 2025, 2024]);
    });

    it('日付の表示', () => {
        expect(formatLedgerDate('2026-12-19')).toBe('2026/12/19（土）');
        expect(formatLedgerDate(null)).toBe('');
    });
});
