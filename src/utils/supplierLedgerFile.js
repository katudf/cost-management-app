import * as xlsx from 'xlsx-js-style';
import { sheetToRowsFromA1 } from './excelImportUtils';
import { parseCsv } from './purchaseLedgerCsv';

/**
 * CSV のバイト列を文字列にする。UTF-8 として読めなければ Shift_JIS（元のシステムの CSV は Shift_JIS が多い）
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
export const decodeCsvBytes = (buffer) => {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        return new TextDecoder('shift_jis').decode(buffer);
    }
};

/**
 * 仕入明細表のファイル（.xlsx / .xls / .csv）を行配列にする。Excel は 1 枚目のシート
 * @param {File} file
 * @returns {Promise<Array<Array>>}
 */
export const readLedgerFileRows = async (file) => {
    const buffer = await file.arrayBuffer();
    if (/\.csv$/i.test(file.name)) {
        return parseCsv(decodeCsvBytes(buffer));
    }
    const workbook = xlsx.read(new Uint8Array(buffer), { type: 'array' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    // 日付「06/30」は文字列のまま読む（Excel の日付型ならシリアル値のまま渡し、解析側で年付きとして扱う）
    return sheetToRowsFromA1(sheet);
};
