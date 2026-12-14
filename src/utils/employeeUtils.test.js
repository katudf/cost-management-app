import { describe, it, expect } from 'vitest';
import { normalizeEmployment, defaultPaidLeaveEligible, suggestWorkersForStaff } from './employeeUtils';
import { EMPLOYMENT_TYPE } from './constants';

describe('normalizeEmployment', () => {
    it('空の入力は null と既定値になる', () => {
        expect(normalizeEmployment({})).toEqual({
            values: {
                employment_type: null, weekly_work_days: null, weekly_work_hours: null,
                paid_leave_eligible: true, on_leave_of_absence: false,
            },
            error: null,
        });
    });

    it('文字列の数値を数に直す', () => {
        const { values, error } = normalizeEmployment({
            employment_type: EMPLOYMENT_TYPE.PART_TIME, weekly_work_days: '3', weekly_work_hours: '18.5',
        });
        expect(error).toBeNull();
        expect(values.weekly_work_days).toBe(3);
        expect(values.weekly_work_hours).toBe(18.5);
    });

    it('パートは週の所定労働日数が必須', () => {
        expect(normalizeEmployment({ employment_type: EMPLOYMENT_TYPE.PART_TIME }).error).toMatch('所定労働日数');
    });

    it('範囲外の日数・時間を止める', () => {
        expect(normalizeEmployment({ weekly_work_days: '0' }).error).toMatch('日数');
        expect(normalizeEmployment({ weekly_work_days: '8' }).error).toMatch('日数');
        expect(normalizeEmployment({ weekly_work_days: 'abc' }).error).toMatch('日数');
        expect(normalizeEmployment({ weekly_work_hours: '200' }).error).toMatch('時間');
    });

    it('知らない雇用区分を止める', () => {
        expect(normalizeEmployment({ employment_type: 'temp' }).error).toMatch('雇用区分');
    });

    it('有給の対象・休職中の値を引き継ぐ', () => {
        const { values } = normalizeEmployment({ paid_leave_eligible: false, on_leave_of_absence: true });
        expect(values.paid_leave_eligible).toBe(false);
        expect(values.on_leave_of_absence).toBe(true);
    });
});

describe('defaultPaidLeaveEligible', () => {
    it('役員だけ対象外', () => {
        expect(defaultPaidLeaveEligible(EMPLOYMENT_TYPE.OFFICER)).toBe(false);
        expect(defaultPaidLeaveEligible(EMPLOYMENT_TYPE.REGULAR)).toBe(true);
        expect(defaultPaidLeaveEligible(EMPLOYMENT_TYPE.PART_TIME)).toBe(true);
        expect(defaultPaidLeaveEligible(null)).toBe(true);
    });
});

describe('suggestWorkersForStaff', () => {
    const workers = [
        { id: 1, name: '山田 太郎', auth_user_id: 'u-1' },
        { id: 2, name: '山田　花子' },
        { id: 3, name: '山田花子', resignation_date: '2026-01-01' },
        { id: 4, name: '山田花子', subcontractor_id: 9 },
        { id: 5, name: '佐藤 一郎' },
    ];

    it('同じログインの作業員を先に、名前が同じ作業員を後に出す', () => {
        const result = suggestWorkersForStaff({ name: '山田 花子', auth_user_id: 'u-1' }, workers);
        expect(result.map(r => [r.worker.id, r.reason])).toEqual([[1, 'login'], [2, 'name']]);
    });

    it('退職者・下請け・ほかの担当者につながっている社員は出さない', () => {
        expect(suggestWorkersForStaff({ name: '山田花子' }, workers, new Set([2]))).toEqual([]);
    });

    it('同じ人がログインと名前の両方で当たっても1回だけ出す', () => {
        const result = suggestWorkersForStaff({ name: '山田太郎', auth_user_id: 'u-1' }, workers);
        expect(result).toHaveLength(1);
        expect(result[0].reason).toBe('login');
    });

    it('当たらなければ空', () => {
        expect(suggestWorkersForStaff({ name: '鈴木' }, workers)).toEqual([]);
        expect(suggestWorkersForStaff(null, workers)).toEqual([]);
    });
});
