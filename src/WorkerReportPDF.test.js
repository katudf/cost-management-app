import { describe, it, expect } from 'vitest';
import { wrapByWidth, fitLines } from './WorkerReportPDF';

// NotoSansJP-Regular の字幅（1/1000 em）
const W = { W: 0.878, M: 0.812, i: 0.275, '0': 0.555 };

describe('wrapByWidth', () => {
    it('半角の大文字は実際の字幅で数え、欄の幅を超えない位置で折り返す', () => {
        // 文字の大きさ 10、幅 40 → 余裕を残した 38.8 に収める。W は 8.78 なので 4 文字（35.1）まで
        const lines = wrapByWidth('WWWWWW', 10, 40);
        expect(lines).toEqual(['WWWW', 'WW']);
        lines.forEach(l => expect([...l].length * W.W * 10).toBeLessThanOrEqual(40));
    });

    it('細い文字は多く詰める', () => {
        expect(wrapByWidth('iiiiiiiiii', 10, 40)).toEqual(['iiiiiiiiii']);
    });

    it('全角は 1 文字 1em で数える', () => {
        expect(wrapByWidth('塗装工事現場', 10, 40)).toEqual(['塗装工', '事現場']);
    });

    it('空文字は空の 1 行', () => {
        expect(wrapByWidth('', 10, 40)).toEqual(['']);
    });
});

describe('fitLines', () => {
    it('収まるなら基準の大きさのまま', () => {
        expect(fitLines(['塗装'], 8, 100, 20)).toEqual({ size: 8, lines: ['塗装'] });
    });

    it('高さに収まるまで文字を小さくする', () => {
        const fit = fitLines(['MMMMMMMMMMMMMMMMMMMM'], 8, 60, 20);
        expect(fit.size).toBeLessThan(8);
        expect(fit.lines.length * fit.size * 1.15).toBeLessThanOrEqual(20);
        fit.lines.forEach(l => expect([...l].length * W.M * fit.size).toBeLessThanOrEqual(60));
    });
});
