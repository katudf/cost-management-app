import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import EmployeesSection, { EMPLOYEES_SUB_TAB } from './EmployeesSection';

describe('従業員タブの中のタブ', () => {
    it('名簿と有給を出し、選んだ方を選択中にする', () => {
        const html = renderToStaticMarkup(
            <EmployeesSection subTab={EMPLOYEES_SUB_TAB.PAID_LEAVE} onSubTabChange={() => {}}><p>中身</p></EmployeesSection>
        );
        expect(html).toContain('名簿');
        expect(html).toContain('有給');
        expect(html).toContain('中身');
        const selected = html.match(/aria-selected="true"[^>]*>.*?<\/button>/)[0];
        expect(selected).toContain('有給');
        expect(selected).not.toContain('名簿');
    });
});
