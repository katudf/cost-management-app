// 年次有給休暇管理簿の Excel（docs/specs/paid-leave.md §4.1。全員分を 1 ファイル・1 人 1 シート）
import * as xlsx from 'xlsx-js-style';
import { EMPLOYMENT_TYPE_LABEL } from './constants';
import {
    formatLedgerDate, LEDGER_SOURCE_LABEL, LEDGER_HEADERS, LEDGER_OVERLAP_NOTE, ledgerTakenText,
} from './paidLeaveLedger';

const BORDER = {
    top: { style: 'thin', color: { rgb: '94A3B8' } },
    bottom: { style: 'thin', color: { rgb: '94A3B8' } },
    left: { style: 'thin', color: { rgb: '94A3B8' } },
    right: { style: 'thin', color: { rgb: '94A3B8' } },
};
const cellStyle = (extra = {}) => ({
    font: { name: 'Meiryo', sz: 10, ...(extra.font || {}) },
    alignment: { vertical: 'top', wrapText: true, ...(extra.alignment || {}) },
    border: BORDER,
    ...(extra.fill ? { fill: extra.fill } : {}),
});

/** 1 人分のシート（ダウンロードはしない。テストからも呼ぶ） */
export const buildPaidLeaveLedgerSheet = (ledger, { exportedAt, yearLabel }) => {
    const lastCol = LEDGER_HEADERS.length - 1;
    const data = [];
    data.push([`年次有給休暇管理簿　${ledger.name}`]);
    data.push([[
        `入社日: ${ledger.hireDate ? formatLedgerDate(ledger.hireDate) : '未入力'}`,
        `雇用区分: ${EMPLOYMENT_TYPE_LABEL[ledger.employmentType] || '未設定'}`,
        ...(ledger.resignationDate ? [`退職日: ${formatLedgerDate(ledger.resignationDate)}`] : []),
    ].join('　')]);
    data.push([`対象: ${yearLabel}　出力日: ${exportedAt}　※ 残日数・消えた日数は出力日の時点。取得日は基準日から 1 年の間の承認済みの有給（出力日より後は予定で、取得日数に入れない）`]);
    const headerRow = data.length;
    data.push(LEDGER_HEADERS);
    const bodyStart = data.length;
    for (const p of ledger.periods) {
        data.push([
            formatLedgerDate(p.grantDate),
            p.obligationTarget ? formatLedgerDate(p.periodEnd) : '対象外',
            formatLedgerDate(p.expiresOn),
            (LEDGER_SOURCE_LABEL[p.source] || p.source || '') + (p.overlapsOther ? `\n${LEDGER_OVERLAP_NOTE}` : ''),
            p.grantedDays,
            p.adjustedDays || '',
            p.takenDays,
            ledgerTakenText(p) || 'なし',
            p.remainingDays ?? '',
            p.expiredDays || '',
            p.resignedDays || '',
        ]);
    }
    if (ledger.periods.length === 0) data.push(['付与の記録がありません']);

    const ws = xlsx.utils.aoa_to_sheet(data);
    ws['!cols'] = [{ wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 28 }, { wch: 8 }, { wch: 10 }, { wch: 10 }];
    ws['!merges'] = [0, 1, 2].map(r => ({ s: { r, c: 0 }, e: { r, c: lastCol } }));
    ws['!rows'] = [{ hpt: 24 }, { hpt: 16 }, { hpt: 16 }, { hpt: 30 },
        ...ledger.periods.map(p => ({ hpt: Math.max(p.overlapsOther ? 42 : 18, 14 * Math.max(1, p.taken.length + (p.preSystemTakenDays > 0 ? 1 : 0))) }))];

    const addr = (r, c) => xlsx.utils.encode_cell({ r, c });
    const setStyle = (r, c, style) => {
        const ref = addr(r, c);
        if (!ws[ref]) ws[ref] = { t: 's', v: '' };
        ws[ref].s = style;
    };
    ws[addr(0, 0)].s = { font: { name: 'Meiryo', sz: 14, bold: true } };
    ws[addr(1, 0)].s = { font: { name: 'Meiryo', sz: 10 } };
    ws[addr(2, 0)].s = { font: { name: 'Meiryo', sz: 9, color: { rgb: '64748B' } } };
    for (let c = 0; c <= lastCol; c++) {
        setStyle(headerRow, c, cellStyle({ font: { bold: true, sz: 9 }, alignment: { horizontal: 'center', vertical: 'center' }, fill: { fgColor: { rgb: 'F1F5F9' } } }));
    }
    for (let r = bodyStart; r < data.length; r++) {
        for (let c = 0; c <= lastCol; c++) {
            const numeric = [4, 5, 6, 8, 9, 10].includes(c);
            setStyle(r, c, cellStyle({ alignment: { horizontal: numeric ? 'right' : 'left' } }));
            if (typeof ws[addr(r, c)].v === 'number') ws[addr(r, c)].z = '0.0';
        }
    }
    return ws;
};

/**
 * Excel のシート名: 31 文字以内。使えない記号（\\ / ? * [ ] :）と先頭・末尾の ' を除き、予約名の History は避ける。
 * 同名（大文字・小文字を区別しない）には (2) を付ける
 */
export const ledgerSheetNames = (names) => {
    const used = new Set();
    return names.map(n => {
        let base = String(n || '').replace(/[\\/?*[\]:]/g, '').trim().replace(/^'+|'+$/g, '').trim() || '社員';
        if (base.toLowerCase() === 'history') base = `${base}_`;
        base = base.slice(0, 27);
        let name = base;
        for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}(${i})`;
        used.add(name.toLowerCase());
        return name;
    });
};

/** 全員分のブック（バイト列） */
export const buildPaidLeaveLedgerWorkbook = (ledgers, { exportedAt, yearLabel }) => {
    const wb = xlsx.utils.book_new();
    const names = ledgerSheetNames(ledgers.map(l => l.name));
    ledgers.forEach((ledger, i) => {
        const ws = buildPaidLeaveLedgerSheet(ledger, { exportedAt, yearLabel });
        ws['!margins'] = { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 };
        xlsx.utils.book_append_sheet(wb, ws, names[i]);
    });
    return xlsx.write(wb, { bookType: 'xlsx', type: 'array' });
};

export const paidLeaveLedgerFileName = (year) => `年次有給休暇管理簿_${year ?? '全期間'}.xlsx`;

/** ダウンロードする（year: 基準日の年。null なら全期間） */
export const exportPaidLeaveLedgerToExcel = (ledgers, { exportedAt, year }) => {
    const wbout = buildPaidLeaveLedgerWorkbook(ledgers, { exportedAt, yearLabel: year ? `基準日が ${year} 年の付与` : 'すべての付与' });
    const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = paidLeaveLedgerFileName(year);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};
