import { describe, it, expect } from 'vitest';
import { importFileSizeError, MAX_EXCEL_IMPORT_BYTES } from './importFileLimit';

describe('importFileSizeError', () => {
    it('上限以下なら null', () => {
        expect(importFileSizeError({ size: 1024 })).toBeNull();
        expect(importFileSizeError({ size: MAX_EXCEL_IMPORT_BYTES })).toBeNull();
    });
    it('上限を超えたら大きさを添えて断る', () => {
        expect(importFileSizeError({ size: MAX_EXCEL_IMPORT_BYTES + 1 })).toMatch(/大きすぎます（10MB）。10MB以下/);
        expect(importFileSizeError({ size: 25 * 1024 * 1024 })).toMatch(/（25MB）/);
    });
    it('大きさが分からなければ止めない', () => {
        expect(importFileSizeError(null)).toBeNull();
        expect(importFileSizeError({})).toBeNull();
    });
});
