import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EMPLOYMENT_TYPE } from '../utils/constants';
import { ConfirmProvider } from './ConfirmProvider';

vi.mock('../hooks/useOrganization', () => ({
    useDepartments: () => ({
        departments: [
            { id: 1, name: '工事部', parent_id: null, is_active: true },
            { id: 2, name: '第1課', parent_id: 1, is_active: true },
            { id: 3, name: '旧部署', parent_id: null, is_active: false },
        ],
        reload: () => Promise.resolve(),
    }),
    fetchWorkerDepartmentId: () => Promise.resolve(null),
}));

const { default: WorkerEditModal } = await import('./WorkerEditModal');

const render = (editingWorker) => renderToStaticMarkup(
    <ConfirmProvider>
        <WorkerEditModal isOpen editingWorker={editingWorker} setEditingWorker={() => {}} onClose={() => {}} onSave={() => {}} />
    </ConfirmProvider>
);

describe('WorkerEditModal の雇用の欄', () => {
    it('自社の社員には雇用区分・所定日数/時間・有給の対象・休職中を出す', () => {
        const html = render({ id: 1, name: '山田 太郎', employment_type: EMPLOYMENT_TYPE.REGULAR, paid_leave_eligible: true });
        expect(html).toContain('雇用区分');
        expect(html).toContain('週の所定労働日数');
        expect(html).toContain('週の所定労働時間');
        expect(html).toContain('有給の対象');
        expect(html).toContain('休職中');
        expect(html).toMatch(/<option value="regular" selected="">正社員<\/option>/);
    });

    it('パートは週の所定労働日数を必須の印付きで出す', () => {
        const html = render({ id: 1, name: '佐藤', employment_type: EMPLOYMENT_TYPE.PART_TIME, weekly_work_days: 3 });
        expect(html).toMatch(/週の所定労働日数<span class="text-red-500"> \*<\/span>/);
        expect(html).toContain('value="3"');
    });

    it('下請けの作業員には雇用の欄を出さない', () => {
        const html = render({ id: 9, name: '下請 八郎', subcontractor_id: 1 });
        expect(html).not.toContain('雇用区分');
    });

    it('有給の対象・休職中のチェックを値どおりに出す', () => {
        const html = render({ id: 1, name: '役員', employment_type: EMPLOYMENT_TYPE.OFFICER, paid_leave_eligible: false, on_leave_of_absence: true });
        const checkboxes = html.match(/<input type="checkbox"[^>]*>/g);
        expect(checkboxes).toHaveLength(2);
        expect(checkboxes[0]).not.toContain('checked');
        expect(checkboxes[1]).toContain('checked');
    });

    it('所属部署は木の順に出し、廃止した部署は今の所属のときだけ出す', () => {
        const html = render({ id: 1, name: '山田', department_id: 2 });
        expect(html).toContain('所属部署');
        expect(html).toMatch(/<option value="2" selected="">　第1課<\/option>/);
        expect(html).not.toContain('旧部署');
        expect(render({ id: 1, name: '山田', department_id: 3 })).toContain('旧部署（廃止）');
    });

    it('下請けの作業員には所属部署を出さない', () => {
        expect(render({ id: 9, name: '下請', subcontractor_id: 1 })).not.toContain('所属部署');
    });
});
