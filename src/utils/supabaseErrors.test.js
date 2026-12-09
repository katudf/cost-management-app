import { describe, it, expect } from 'vitest';
import { isMissingRpcError } from './supabaseErrors';

describe('supabaseErrors', () => {
    it('関数が無いときは PGRST202', () => {
        expect(isMissingRpcError({ code: 'PGRST202' })).toBe(true);
        expect(isMissingRpcError({ code: '42501' })).toBe(false);
        expect(isMissingRpcError(null)).toBe(false);
    });
});
