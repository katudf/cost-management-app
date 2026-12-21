import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMultipleWorkersReportPDF, generateWorkerReportPDF } from './pdfExportUtils';

const ORIGIN = 'https://app.example';
const DAYS = Array.from({ length: 7 }, (_, i) => `2026-12-${14 + i}`);
const WORKER = { workerName: '作業員A', days: DAYS, recordsData: [], projects: [], subcontractorsData: [] };
const SCRIPT_TAG = `<script src="${ORIGIN}/print-window.js"></script>`;

describe('日報の印刷画面', () => {
    let html;
    let opened;

    beforeEach(() => {
        html = '';
        opened = { document: { write: (s) => { html += s; }, close: vi.fn() }, print: vi.fn() };
        vi.stubGlobal('window', { open: vi.fn(() => opened), location: { origin: ORIGIN } });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const cases = [
        ['1人分', () => generateWorkerReportPDF('作業員A', '2026-12-14', DAYS, [], [], [])],
        ['まとめて', () => generateMultipleWorkersReportPDF([WORKER], '2026-12-14')],
    ];

    it.each(cases)('%s: CSP に止められる書き方をせず、ボタンの後ろでスクリプトを読み込む', (_, generate) => {
        generate();
        expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
        expect(html.match(/<script/g)).toHaveLength(1);
        const button = html.search(/<div class="print-btn-bar no-print">\s*<button type="button">/);
        expect(button).toBeGreaterThan(-1);
        expect(html.indexOf(SCRIPT_TAG)).toBeGreaterThan(button);
    });

    it('autoPrint のときだけ、読み込み後に印刷ダイアログを出す', () => {
        vi.useFakeTimers();
        generateMultipleWorkersReportPDF([WORKER], '2026-12-14', [], false);
        expect(opened.onload).toBeUndefined();

        generateMultipleWorkersReportPDF([WORKER], '2026-12-14');
        opened.onload();
        vi.runAllTimers();
        expect(opened.print).toHaveBeenCalledTimes(1);
    });

    it('窓を開けなければ例外にする', () => {
        window.open.mockReturnValue(null);
        expect(() => generateMultipleWorkersReportPDF([WORKER], '2026-12-14')).toThrow('ポップアップがブロックされました');
    });
});

describe('public/print-window.js', () => {
    it('印刷ボタンを押すと、印刷画面自身の print を呼ぶ', () => {
        const source = readFileSync(new URL('../../public/print-window.js', import.meta.url), 'utf-8');
        let onClick;
        const button = { addEventListener: (type, fn) => { if (type === 'click') onClick = fn; } };
        const doc = { querySelector: (selector) => (selector === '.print-btn-bar button' ? button : null) };
        const win = { print: vi.fn() };
        new Function('document', 'window', source)(doc, win);
        onClick();
        expect(win.print).toHaveBeenCalledTimes(1);
    });
});
