import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { importPrivateKey } from './lineworks.ts';

describe('importPrivateKey', () => {
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
        .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

    it('改行の入った PEM を読める', async () => {
        await expect(importPrivateKey(pem)).resolves.toBeTruthy();
    });

    it('Secrets で改行が「\\n」の 2 文字に化けた PEM も読める', async () => {
        const escaped = pem.trim().replace(/\n/g, '\\n');
        expect(escaped).not.toContain('\n');
        await expect(importPrivateKey(escaped)).resolves.toBeTruthy();
    });
});
