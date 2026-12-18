import { describe, it, expect } from 'vitest';
import {
    leaveFormUnits, leaveFormUnitOf, departmentPath, approverTitle, buildLeaveFormApprovals, rangeLeaveNote,
    buildLeaveForm, LEAVE_FORM_LINE, formDateParts, formTimeParts, isLeaveFormPrintable, stampName,
} from './paidLeaveFormUtils';

const departments = [
    { id: 1, name: '工事部', parent_id: null, head_worker_id: 5, head_title: '部長', is_active: true },
    { id: 2, name: '第1課', parent_id: 1, head_worker_id: 2, head_title: '課長', is_active: true },
    { id: 3, name: '塗装班', parent_id: 2, head_worker_id: 7, head_title: '', is_active: true },
];

const step = (n, approver, over = {}) => ({
    step: n, approver_worker_id: approver, decision: null, decided_by_worker_id: null, decided_at: null, comment: null, ...over,
});
const approved = (n, approver, at, by = approver) => step(n, approver, { decision: 'approved', decided_by_worker_id: by, decided_at: at });

const req = (id, date, over = {}) => ({
    id, worker_id: 1, leave_date: date, part: 'full', days: 1, status: 'pending', group_id: null, reason: null,
    source: 'daily_report', requested_by_name: null, created_at: '2026-12-01T01:00:00Z',
    steps: [step(1, 2), step(2, 5)], ...over,
});

const ctx = (over = {}) => ({
    applicants: new Map([[1, { worker_name: '田中 太郎', department_id: 2 }], [10, { worker_name: '田中 太郎', department_id: 2 }],
        [20, { worker_name: '田中 太郎', department_id: 2 }], [30, { worker_name: '田中 太郎', department_id: 2 }]]),
    deciderNames: new Map([['1|1', '鈴木 次郎'], ['1|2', '五郎'], ['10|1', '鈴木 次郎'], ['10|2', '事務 花子']]),
    workerNames: new Map([[2, '鈴木 次郎'], [5, '五郎']]),
    departments,
    holidays: [],
    printedOn: '2026-12-18',
    ...over,
});

describe('申請書の単位（R3・R5）', () => {
    it('期間でまとめた申請は 1 枚、ほかは 1 件 1 枚。却下・取り下げ・取り消しは出さない', () => {
        const units = leaveFormUnits([
            req(3, '2026-12-25', { group_id: 'g' }), req(1, '2026-12-20'), req(2, '2026-12-24', { group_id: 'g' }),
            req(4, '2026-12-26', { group_id: 'g', status: 'rejected' }), req(5, '2026-12-30', { status: 'cancelled' }),
        ]);
        expect(units.map(u => u.map(r => r.id))).toEqual([[1], [2, 3]]);
        expect(isLeaveFormPrintable({ status: 'withdrawn' })).toBe(false);
        const all = [req(2, '2026-12-24', { group_id: 'g' }), req(3, '2026-12-25', { group_id: 'g' }), req(4, '2026-12-26', { group_id: 'g', status: 'rejected' })];
        expect(leaveFormUnitOf(all[1], all).map(r => r.id)).toEqual([2, 3]);
    });
});

describe('所属と承認欄（R2・R6）', () => {
    it('所属は親の部署から並べる', () => {
        expect(departmentPath(3, departments)).toBe('工事部 第1課 塗装班');
        expect(departmentPath(null, departments)).toBe('');
    });

    it('役職名は部署長をしている部署の役職名、空なら既定', () => {
        expect(approverTitle(5, departments, '課長')).toBe('部長');
        expect(approverTitle(7, departments, '課長')).toBe('課長');
        expect(approverTitle(null, departments, '部長')).toBe('部長');
    });

    it('部署長を兼ねる承認者は、申請者の部署から親へたどって見つかった部署の役職名', () => {
        const deps = [
            { id: 1, name: '工事部', parent_id: null, head_worker_id: 5, head_title: '部長', is_active: true },
            { id: 2, name: '第1課', parent_id: 1, head_worker_id: 2, head_title: '課長', is_active: true },
            { id: 4, name: '第2課', parent_id: 1, head_worker_id: 5, head_title: '課長代理', is_active: true },
        ].sort((a, b) => b.id - a.id);
        expect(approverTitle(5, deps, '部長', 2)).toBe('部長');
        expect(approverTitle(5, deps, '課長', 4)).toBe('課長代理');
    });

    it('印鑑の字は姓（空白まで）。空白が無ければ名前、長ければ先頭 4 字', () => {
        expect(stampName('鈴木 次郎')).toBe('鈴木');
        expect(stampName('佐々木\u3000一郎')).toBe('佐々木');
        expect(stampName('五郎')).toBe('五郎');
        expect(stampName('勅使河原長太郎')).toBe('勅使河原');
        expect(stampName(null)).toBe('');
    });

    it('全部の日が承認した段だけ、印鑑を押す（日付は入れない）', () => {
        const unit = [
            req(10, '2026-12-24', { steps: [approved(1, 2, '2026-12-02T01:00:00Z'), step(2, 5)] }),
            req(11, '2026-12-25', { steps: [approved(1, 2, '2026-12-03T01:00:00Z'), step(2, 5)] }),
        ];
        expect(buildLeaveFormApprovals(unit, ctx())).toEqual([{ title: '課長', stamp: { name: '鈴木', proxy: false } }, { title: '部長', stamp: null }]);
        unit[1].steps[0] = step(1, 2);
        expect(buildLeaveFormApprovals(unit, ctx())[0].stamp).toBeNull();
    });

    it('まとまりで日によって決めた人が違えば、最後に決めた日の人（代理承認ならその印）を出す', () => {
        const unit = [
            req(10, '2026-12-24', { steps: [approved(1, 2, '2026-12-02T01:00:00Z'), step(2, 5)] }),
            req(20, '2026-12-25', { steps: [approved(1, 2, '2026-12-05T01:00:00Z', null), step(2, 5)] }),
        ];
        const c = ctx({ deciderNames: new Map([['10|1', '鈴木 次郎'], ['20|1', '事務 花子']]) });
        expect(buildLeaveFormApprovals(unit, c)[0].stamp).toEqual({ name: '事務', proxy: true });
    });

    it('承認者以外（事務所）が決めた段は代理承認。1 段目が部長なら右の枠の見出しが部長', () => {
        const unit = [req(10, '2026-12-24', { steps: [approved(1, 5, '2026-12-02T01:00:00Z'), approved(2, null, '2026-12-04T01:00:00Z', null)] })];
        expect(buildLeaveFormApprovals(unit, ctx())).toEqual([
            { title: '部長', stamp: { name: '鈴木', proxy: false } },
            { title: '部長', stamp: { name: '事務', proxy: true } },
        ]);
    });
});

describe('期間の注記（R3）', () => {
    it('会社の休みと、自分で外した平日を分けて出す', () => {
        expect(rangeLeaveNote(['2026-12-24', '2026-12-26', '2026-12-28', '2026-12-29'], [{ date: '2026-12-28', description: '会議' }]))
            .toBe('12/27(日) は会社の休み、12/25(金) は出勤');
        expect(rangeLeaveNote(['2026-12-24', '2026-12-25'], [])).toBeNull();
    });
});

describe('申請書 1 枚の中身', () => {
    it('終日の 1 日は ①、申請日は入れた日（変えたらその日）、承認待ちの印', () => {
        const form = buildLeaveForm([req(1, '2026-12-24', { reason: '通院' })], ctx());
        expect(form.line).toEqual({ type: LEAVE_FORM_LINE.SINGLE, date: '2026-12-24' });
        expect(form.workerName).toBe('田中 太郎');
        expect(form.departmentPath).toBe('工事部 第1課');
        expect(form.appliedOn).toBe('2026-12-01');
        expect(form.reason).toBe('通院');
        expect(form.pending).toBe(true);
        expect(form).not.toHaveProperty('late');
        expect(buildLeaveForm([req(1, '2026-12-24')], ctx({ appliedOn: '2026-12-05' })).appliedOn).toBe('2026-12-05');
    });

    it('半日は ③ で、午前は始業から 12:00、午後は 13:00 から季節の終業（夏季 17:30・冬季 17:00）', () => {
        expect(buildLeaveForm([req(1, '2026-12-24', { part: 'am', days: 0.5 })], ctx()).line)
            .toEqual({ type: LEAVE_FORM_LINE.TIME, date: '2026-12-24', startTime: '08:00', endTime: '12:00' });
        expect(buildLeaveForm([req(1, '2026-12-24', { part: 'pm', days: 0.5 })], ctx()).line.endTime).toBe('17:00');
        expect(buildLeaveForm([req(1, '2026-07-24', { part: 'pm', days: 0.5 })], ctx()).line.endTime).toBe('17:30');
    });

    it('期間でまとめた申請は ②。有給の日数・代理入力・事後は出さない', () => {
        const unit = [
            req(20, '2026-12-24', { group_id: 'g', source: 'admin', requested_by_name: '佐藤', created_at: '2026-12-24T03:00:00Z' }),
            req(30, '2026-12-25', { group_id: 'g', source: 'admin', requested_by_name: '佐藤', created_at: '2026-12-24T03:00:00Z' }),
        ];
        const form = buildLeaveForm(unit, ctx());
        expect(form.line).toEqual({ type: LEAVE_FORM_LINE.RANGE, date: '2026-12-24', to: '2026-12-25' });
        expect(form.note).toBeNull();
        expect(form).not.toHaveProperty('proxyName');
        expect(form).not.toHaveProperty('late');
    });

    it('様式の日付・時刻の部品', () => {
        expect(formDateParts('2026-12-24')).toEqual({ y: '2026', m: '12', d: '24', dow: '木' });
        expect(formTimeParts('08:00')).toEqual({ h: '8', mi: '00' });
    });
});
