import { describe, it, expect } from 'vitest';
import {
    CERT_EXPIRY_WARNING_DAYS,
    daysUntilExpiry,
    classifyCertExpiry,
    collectCertExpiryAlerts,
    countCertExpiryAlerts,
    summarizeCertExpiryAlerts,
} from './certificationExpiry';

// 日本時間 2026-12-10 12:00
const now = new Date('2026-12-10T03:00:00Z');

describe('daysUntilExpiry', () => {
    it('今日が期限日なら 0、明日なら 1、昨日なら -1', () => {
        expect(daysUntilExpiry('2026-12-10', now)).toBe(0);
        expect(daysUntilExpiry('2026-12-11', now)).toBe(1);
        expect(daysUntilExpiry('2026-12-09', now)).toBe(-1);
    });

    it('日本時間で日付を数える（UTC では前日でも日本時間の今日を使う）', () => {
        const jstMorning = new Date('2026-12-09T15:30:00Z'); // 日本時間 2026-12-10 00:30
        expect(daysUntilExpiry('2026-12-10', jstMorning)).toBe(0);
    });

    it('スラッシュ区切り・時刻付きも読む', () => {
        expect(daysUntilExpiry('2026/12/20', now)).toBe(10);
        expect(daysUntilExpiry('2026-12-20T00:00:00', now)).toBe(10);
    });

    it('月・年をまたいでも数える', () => {
        expect(daysUntilExpiry('2027-02-08', now)).toBe(60);
    });

    it('空・読めない・存在しない日付は null', () => {
        expect(daysUntilExpiry(null, now)).toBeNull();
        expect(daysUntilExpiry('', now)).toBeNull();
        expect(daysUntilExpiry('未定', now)).toBeNull();
        expect(daysUntilExpiry('2026-02-30', now)).toBeNull();
    });
});

describe('classifyCertExpiry', () => {
    it('期限切れ・期限が近い・まだ先を分ける（境界は 60 日後まで含む）', () => {
        expect(CERT_EXPIRY_WARNING_DAYS).toBe(60);
        expect(classifyCertExpiry('2026-12-09', { now })).toBe('expired');
        expect(classifyCertExpiry('2026-12-10', { now })).toBe('soon');
        expect(classifyCertExpiry('2027-02-08', { now })).toBe('soon'); // 60 日後
        expect(classifyCertExpiry('2027-02-09', { now })).toBeNull(); // 61 日後
        expect(classifyCertExpiry(null, { now })).toBeNull();
    });

    it('日数を変えられる', () => {
        expect(classifyCertExpiry('2026-12-25', { now, days: 14 })).toBeNull();
        expect(classifyCertExpiry('2026-12-24', { now, days: 14 })).toBe('soon');
    });
});

describe('collectCertExpiryAlerts / countCertExpiryAlerts', () => {
    const workers = [
        {
            id: 1, name: '山田 太郎', resignation_date: null,
            certifications: [
                { id: 11, name: '足場の組立て等作業主任者', expiryDate: '2027-01-15' },
                { id: 12, name: '玉掛け', expiryDate: '2026-11-30' },
                { id: 13, name: '職長教育', expiryDate: '2028-04-01' },
                { id: 14, name: '有機溶剤作業主任者', expiryDate: null },
            ],
        },
        {
            id: 2, name: '佐藤 次郎', resignation_date: '2026-12-01', // 退職済み
            certifications: [{ id: 21, name: '玉掛け', expiryDate: '2026-12-20' }],
        },
        {
            id: 3, name: '鈴木 三郎', resignation_date: '2027-03-31', // 退職予定（まだ在籍）
            certifications: [{ id: 31, name: '', expiryDate: '2026-12-20' }],
        },
        {
            id: 4, name: '協力 業者', subcontractor_id: 9, // 協力業者の作業員は除く
            certifications: [{ id: 41, name: '玉掛け', expiryDate: '2026-12-20' }],
        },
        {
            id: 5, name: '  ', // 名前が空は除く
            certifications: [{ id: 51, name: '玉掛け', expiryDate: '2026-12-20' }],
        },
        { id: 6, name: '資格なし' },
    ];

    it('退職者・協力業者・名前が空の作業員を除き、期限の早い順に並べる', () => {
        const alerts = collectCertExpiryAlerts(workers, { now });
        expect(alerts.map(a => a.certId)).toEqual([12, 31, 11]);
        expect(alerts[0]).toEqual({
            workerId: 1, workerName: '山田 太郎', certId: 12, certName: '玉掛け',
            expiryDate: '2026-11-30', daysLeft: -10, status: 'expired',
        });
        expect(alerts[1].certName).toBe('（名称なし）');
        expect(alerts[2]).toMatchObject({ status: 'soon', daysLeft: 36 });
    });

    it('件数を数える', () => {
        expect(countCertExpiryAlerts(workers, { now })).toEqual({ expired: 1, soon: 2, total: 3 });
    });

    it('空・undefined なら 0 件', () => {
        expect(countCertExpiryAlerts(undefined, { now })).toEqual({ expired: 0, soon: 0, total: 0 });
        expect(collectCertExpiryAlerts([], { now })).toEqual([]);
    });
});

describe('summarizeCertExpiryAlerts', () => {
    it('一覧から期限切れ・期限が近いの件数を数える', () => {
        expect(summarizeCertExpiryAlerts([{ status: 'expired' }, { status: 'soon' }, { status: 'soon' }]))
            .toEqual({ expired: 1, soon: 2, total: 3 });
        expect(summarizeCertExpiryAlerts([])).toEqual({ expired: 0, soon: 0, total: 0 });
        expect(summarizeCertExpiryAlerts(undefined)).toEqual({ expired: 0, soon: 0, total: 0 });
    });
});
