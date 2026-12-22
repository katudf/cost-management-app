import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import SaveStatus from './SaveStatus';

const render = (props) => renderToStaticMarkup(<SaveStatus isSaving={false} isDirty={false} {...props} />);

describe('SaveStatus', () => {
    const savedAt = new Date(2026, 11, 23, 9, 5);
    it('保存中 → 変更あり → 保存済み の順に優先して出す', () => {
        expect(render({ isSaving: true, isDirty: true, savedAt })).toContain('保存中');
        expect(render({ isDirty: true, savedAt })).toContain('保存していない変更があります');
        expect(render({ savedAt })).toContain('保存しました 9:05');
    });
    it('何も変えていなければ文字を出さない', () => {
        expect(render({})).toContain('data-status="none"');
        expect(render({})).not.toContain('保存');
    });
});
