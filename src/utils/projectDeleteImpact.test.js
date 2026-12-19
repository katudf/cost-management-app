import { describe, it, expect } from 'vitest';
import { buildProjectDeleteMessage } from './projectDeleteImpact';

describe('buildProjectDeleteMessage', () => {
    it('日報 0 件でも、協力業者の記録や承認が消えることを示す', () => {
        const msg = buildProjectDeleteMessage('現場A', {
            task_records: 0, assignments: 0, project_tasks: 0,
            overtime_approvals: 5, subcontractor_records: 30, subcontract_contracts: 1,
        });
        expect(msg).toContain('・日報 0 件');
        expect(msg).toContain('・残業の申請・承認 5 件');
        expect(msg).toContain('・協力業者の記録 30 件');
        expect(msg).toContain('・協力業者の契約 1 件');
        expect(msg).toContain('「完了」にして非表示');
    });

    it('0 件の項目（日報・配置・作業項目以外）は出さない', () => {
        const msg = buildProjectDeleteMessage('現場A', { task_records: 0, assignments: 0, project_tasks: 0 });
        expect(msg).not.toContain('協力業者');
        expect(msg).not.toContain('「完了」にして非表示');
    });

    it('紐付いた見積は消えず、紐付けが外れることを示す', () => {
        expect(buildProjectDeleteMessage('', { linked_estimates: 2 })).toContain('見積 2 件は消えず');
        expect(buildProjectDeleteMessage('', {})).toContain('「無題の現場」');
    });

    it('紐付いた仕入は消えず、紐付けが外れることを示す（0 件なら出さない）', () => {
        expect(buildProjectDeleteMessage('現場A', { linked_purchase_records: 3 })).toContain('仕入 3 件は消えず');
        expect(buildProjectDeleteMessage('現場A', { linked_purchase_records: 0 })).not.toContain('仕入');
        expect(buildProjectDeleteMessage('現場A', { linked_supplier_ledger_entries: 12 })).toContain('仕入先台帳の 12 行は消えず');
        expect(buildProjectDeleteMessage('現場A', { linked_supplier_ledger_entries: 0 })).not.toContain('仕入先台帳');
    });
});
