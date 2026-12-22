import * as xlsx from 'xlsx-js-style';
import { calculateNinku, calculateNinkuExact, roundNinku, formatTimeDisplay, splitRecordOvertime } from './workTimeUtils';
import { buildBreakNotes } from './workerReportModel';
import { buildDayOvertimeLines } from './overtimeReportUtils';
import { getReportDayOffLabel, getReportHalfDayLeaveLabel, getReportSubstituteNotes } from './reportDayOffUtils';
import layoutData from '../layout_react.json';
import * as fflate from 'fflate';
import { toDateStr } from './dateUtils';  // ローカル日付（toISOString は UTC で朝 9 時前に前日になる）

/**
 * 作業手当の対象作業（work_allowance=true）を作業項目ごとに集計し、
 * 「作業名 実働h」形式の行を返す。承認待ちの現場が含まれる場合は「（未承認）」を付与する。
 */
const buildWorkAllowanceLines = (dayRecords, date, workAllowanceApprovals = []) => {
    const taskMap = {};
    (dayRecords || []).forEach(r => {
        if (!r.work_allowance) return;
        const taskName = r.ProjectTasks?.name || '不明な作業';
        if (!taskMap[taskName]) taskMap[taskName] = 0;
        taskMap[taskName] += Number(r.hours || 0);
    });
    const allowanceProjectIds = [...new Set(
        (dayRecords || []).filter(r => r.work_allowance).map(r => String(r.project_id))
    )];
    const hasUnapproved = allowanceProjectIds.some(pid =>
        !(workAllowanceApprovals || []).some(a =>
            String(a.project_id) === pid && a.date === date && a.status === 'approved'
        )
    );
    return Object.entries(taskMap).map(([name, hours]) =>
        `${name} ${hours.toFixed(1)}h${hasUnapproved ? '（未承認）' : ''}`
    );
};

/**
 * A4横向き・1ページに収まる印刷設定を適用する共通ヘルパー
 */
const applyA4LandscapePrintSettings = (ws) => {
    // 用紙: A4 (paperSize=9), 横向き, 1ページ幅に収める
    ws['!pageSetup'] = {
        paperSize: 9,            // A4
        orientation: 'landscape', // 横向き
        fitToWidth: 1,           // 幅を1ページに収める
        fitToHeight: 0,          // 高さは制限なし（複数ページ可）
        scale: 0,                // fitToPage使用時はscale=0
    };
    // 余白 (インチ単位、狭めに設定)
    ws['!margins'] = {
        left: 0.4,
        right: 0.4,
        top: 0.4,
        bottom: 0.4,
        header: 0.2,
        footer: 0.2,
    };
};

/**
 * 現場サマリーをExcelに出力する
 */
export const exportToExcel = (activeProject, summaryData) => {
    if (!activeProject || summaryData.items.length === 0) return;

    // 現場名ヘッダー行を作成
    const siteNameRow = [`現場名: ${activeProject.siteName || '無題'}`];

    // Excel書き込みデータ作成（サマリー用）
    const ws1Data = [
        siteNameRow,
        ["項目", "予定時間", "実績時間", "進捗率(%)", "時間差異", "予測損益", "状況"]
    ];
    summaryData.items.forEach(item => {
        ws1Data.push([
            item.task,
            item.target,
            item.actual,
            item.progress,
            item.variance == null ? '-' : item.variance.toFixed(1),
            item.predictedProfitLoss == null ? '-' : item.predictedProfitLoss.toLocaleString() + '円',
            item.status === 'unreported' ? '日報なし' : item.status === 'danger' ? '要注意' : item.status === 'warning' ? '警告' : '順調'
        ]);
    });
    // 遠方の現場への移動（早出）。目標は無く、実績と労務費だけ（工種には割り振らない）
    if (summaryData.travel) {
        ws1Data.push([
            '移動（早出）',
            '-',
            summaryData.travel.actual,
            '-',
            '-',
            (-Math.round(summaryData.travel.cost)).toLocaleString() + '円',
            '-',
        ]);
    }
    // 合計行（サマリー）
    ws1Data.push([
        "【合計】",
        summaryData.totalTarget,
        summaryData.totalActual,
        "-",
        "-",
        summaryData.totalPredictedProfitLoss == null ? '未集計' : summaryData.totalPredictedProfitLoss.toLocaleString() + '円',
        "-"
    ]);

    // Excel書き込みデータ作成（詳細用）
    // 時間外は見出しを 2 段にする（docs/specs/early-overtime-travel.md 決定 #21）:
    //   承認の区分 = 早出（承認不要）＋ 承認対象（この 2 列を足すと時間外）、原価の区分 = うち移動（早出）
    const departures = activeProject.departures || [];
    const ws2Data = [
        siteNameRow,
        ["作業項目", "作業内容", "作業員", "開始", "終了", "実働時間", "時間外", "承認の区分", "", "原価の区分", "日付"],
        ["", "", "", "", "", "", "", "早出（承認不要）", "承認対象", "うち移動（早出）", ""],
    ];
    const detailRows = [];
    activeProject.records.forEach(r => {
        const taskName = activeProject.masterData.find(m => m.id === r.taskId)?.task || '不明';
        const overtime = splitRecordOvertime(r);
        detailRows.push([
            taskName,
            r.memo || '',
            r.worker || '未設定',
            r.start_time ? formatTimeDisplay(r.start_time) : '',
            r.end_time ? formatTimeDisplay(r.end_time) : '',
            r.hours || 0,
            r.overtime_hours || 0,
            overtime.early,
            overtime.late,
            0,
            r.date || '',
        ]);
    });
    // 会社出発から現場での作業開始までの移動を「移動（早出）」の行として出す（開始 = 会社出発時刻）
    departures.forEach(d => {
        const earlyOk = Number(d.early_ok_hours) || 0;
        const earlyUnapproved = Number(d.early_unapproved_hours) || 0;
        detailRows.push([
            '移動（早出）',
            '',
            d.worker_name || '未設定',
            formatTimeDisplay(d.departure_time),
            '',
            Number(d.travel_hours) || 0,
            Math.round((earlyOk + earlyUnapproved) * 100) / 100,
            earlyOk,
            earlyUnapproved,
            Math.round((earlyOk + earlyUnapproved) * 100) / 100,
            d.date || '',
        ]);
    });
    // 日付の新しい順（日報の並びと同じ）。同じ日付の中は元の順
    detailRows
        .map((row, index) => ({ row, index }))
        .sort((a, b) => String(b.row[10]).localeCompare(String(a.row[10])) || a.index - b.index)
        .forEach(({ row }) => ws2Data.push(row));

    const wb = xlsx.utils.book_new();
    const ws1 = xlsx.utils.aoa_to_sheet(ws1Data);
    const ws2 = xlsx.utils.aoa_to_sheet(ws2Data);

    // スタイル設定
    const borderStyle = {
        top: { style: "thin" },
        bottom: { style: "thin" },
        left: { style: "thin" },
        right: { style: "thin" }
    };
    const headerStyle = {
        font: { bold: true, name: "BIZ UDゴシック" },
        fill: { fgColor: { rgb: "EFEFEF" } },
        border: borderStyle
    };
    const dataStyle = {
        font: { name: "BIZ UDゴシック" },
        border: borderStyle
    };

    const applyStyleToSheet = (ws, columnsCount, headerRows = 1) => {
        if (!ws['!ref']) return;

        // 現場名のセル（A1）をマージする
        if (!ws['!merges']) ws['!merges'] = [];
        ws['!merges'].push({ s: { r: 0, c: 0 }, e: { r: 0, c: columnsCount - 1 } });

        const range = xlsx.utils.decode_range(ws['!ref']);
        for (let R = range.s.r; R <= range.e.r; ++R) {
            for (let C = range.s.c; C <= range.e.c; ++C) {
                const cellRef = xlsx.utils.encode_cell({ r: R, c: C });
                if (!ws[cellRef]) continue;
                if (R === 0) {
                    ws[cellRef].s = {
                        font: { bold: true, sz: 12, name: "BIZ UDゴシック" },
                        alignment: { vertical: "center", horizontal: "left" }
                    };
                } else if (R >= 1 && R <= headerRows) {
                    ws[cellRef].s = { ...headerStyle, alignment: { vertical: "center", horizontal: "center", wrapText: true } };
                } else {
                    ws[cellRef].s = Object.assign({}, ws[cellRef].s || {}, dataStyle);
                }
            }
        }
    };

    // 2 段の見出しの結合（1 段だけの列は縦に、区分の見出しは横に）
    const mergeTwoRowHeader = (ws, singleCols, groups) => {
        if (!ws['!merges']) ws['!merges'] = [];
        singleCols.forEach(c => ws['!merges'].push({ s: { r: 1, c }, e: { r: 2, c } }));
        groups.forEach(([c1, c2]) => ws['!merges'].push({ s: { r: 1, c: c1 }, e: { r: 1, c: c2 } }));
    };
    applyStyleToSheet(ws1, 7);
    applyStyleToSheet(ws2, 11, 2);
    mergeTwoRowHeader(ws2, [0, 1, 2, 3, 4, 5, 6, 10], [[7, 8]]);

    // 作業員別の集計データ作成（レコードごとの日付で季節別に人工数を算出し合算）
    const workerHours = {};
    activeProject.records.forEach(r => {
        const workerName = r.worker || '未設定';
        if (!workerHours[workerName]) {
            workerHours[workerName] = { hours: 0, overtime: 0, early: 0, late: 0, ninku: 0 };
        }
        workerHours[workerName].hours += Number(r.hours || 0);
        const split = splitRecordOvertime(r);
        workerHours[workerName].overtime += split.total;
        workerHours[workerName].early += split.early;
        workerHours[workerName].late += split.late;
        // 丸める前の値で足し、出力するときに丸める（1件ずつ丸めると合計がずれる）
        workerHours[workerName].ninku += calculateNinkuExact(Number(r.hours || 0), r.date);
    });
    // 移動（早出）も作業員の労働時間・人工に入れる
    departures.forEach(d => {
        const workerName = d.worker_name || '未設定';
        if (!workerHours[workerName]) {
            workerHours[workerName] = { hours: 0, overtime: 0, early: 0, late: 0, travel: 0, ninku: 0 };
        }
        const earlyOk = Number(d.early_ok_hours) || 0;
        const earlyUnapproved = Number(d.early_unapproved_hours) || 0;
        workerHours[workerName].hours += Number(d.travel_hours) || 0;
        workerHours[workerName].overtime += earlyOk + earlyUnapproved;
        workerHours[workerName].early += earlyOk;
        workerHours[workerName].late += earlyUnapproved;
        workerHours[workerName].travel = (workerHours[workerName].travel || 0) + earlyOk + earlyUnapproved;
        workerHours[workerName].ninku += calculateNinkuExact(Number(d.travel_hours) || 0, d.date);
    });

    const ws3Data = [
        siteNameRow,
        ["作業員名", "延べ実労働時間 (h)", "うち時間外 (h)", "承認の区分", "", "原価の区分", "延べ人工"],
        ["", "", "", "早出（承認不要）", "承認対象", "うち移動（早出）", ""],
    ];

    let totalWorkerHours = 0;
    let totalWorkerOvertime = 0;
    let totalWorkerEarly = 0;
    let totalWorkerLate = 0;
    let totalWorkerTravel = 0;
    let totalWorkerNinku = 0;
    const sortedWorkers = Object.keys(workerHours).sort((a, b) => workerHours[b].hours - workerHours[a].hours);

    sortedWorkers.forEach(worker => {
        const { hours, overtime, early, late, ninku } = workerHours[worker];
        const travel = workerHours[worker].travel || 0;
        totalWorkerHours += hours;
        totalWorkerOvertime += overtime;
        totalWorkerEarly += early;
        totalWorkerLate += late;
        totalWorkerTravel += travel;
        totalWorkerNinku += ninku;
        ws3Data.push([
            worker,
            parseFloat(hours.toFixed(1)),
            parseFloat(overtime.toFixed(1)),
            parseFloat(early.toFixed(1)),
            parseFloat(late.toFixed(1)),
            parseFloat(travel.toFixed(1)),
            roundNinku(ninku),
        ]);
    });

    ws3Data.push([
        "【合計】",
        parseFloat(totalWorkerHours.toFixed(1)),
        parseFloat(totalWorkerOvertime.toFixed(1)),
        parseFloat(totalWorkerEarly.toFixed(1)),
        parseFloat(totalWorkerLate.toFixed(1)),
        parseFloat(totalWorkerTravel.toFixed(1)),
        roundNinku(totalWorkerNinku)
    ]);

    const ws3 = xlsx.utils.aoa_to_sheet(ws3Data);
    applyStyleToSheet(ws3, 7, 2);
    mergeTwoRowHeader(ws3, [0, 1, 2, 6], [[3, 4]]);

    // 列幅の簡易調整
    ws1['!cols'] = [{ wch: 20 }, { wch: 15 }, { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 10 }];
    ws2['!cols'] = [{ wch: 20 }, { wch: 30 }, { wch: 15 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 16 }, { wch: 10 }, { wch: 16 }, { wch: 15 }];
    ws3['!cols'] = [{ wch: 20 }, { wch: 22 }, { wch: 16 }, { wch: 16 }, { wch: 12 }, { wch: 16 }, { wch: 14 }];

    // A4横向き印刷設定
    applyA4LandscapePrintSettings(ws1);
    applyA4LandscapePrintSettings(ws2);
    applyA4LandscapePrintSettings(ws3);

    xlsx.utils.book_append_sheet(wb, ws1, "現場サマリー");
    xlsx.utils.book_append_sheet(wb, ws2, "作業項目別詳細");
    xlsx.utils.book_append_sheet(wb, ws3, "作業員別集計");

    const today = toDateStr(new Date());
    const raw = xlsx.write(wb, { bookType: 'xlsx', type: 'array' });
    const rawUint8 = new Uint8Array(raw);
    const ps = {
        paperSize: 9, // A4
        orientation: 'landscape' // 横向き
    };
    injectPageSetupAndSave(rawUint8, `${activeProject.siteName}_工数管理レポート_${today}.xlsx`, ps);
};


/**
 * layout_react.json のボーダー文字列を xlsx-js-style のボーダーオブジェクトに変換する
 * 例: "2px solid #000" → { style: "medium", color: { rgb: "000000" } }
 *     "1px dotted #000" → { style: "dotted", color: { rgb: "000000" } }
 */
const parseBorder = (borderStr) => {
    if (!borderStr) return undefined;
    const parts = borderStr.trim().split(/\s+/);
    if (parts.length < 3) return { style: "thin" };
    const widthPx = parseFloat(parts[0]);
    const lineStyle = parts[1]; // solid, dotted, dashed
    const colorHex = parts[2].replace('#', '');

    let xlStyle = 'thin';
    if (lineStyle === 'dotted') xlStyle = 'dotted';
    else if (lineStyle === 'dashed') xlStyle = 'dashed';
    else if (widthPx >= 2) xlStyle = 'medium';
    else xlStyle = 'thin';

    return { style: xlStyle, color: { rgb: colorHex.padStart(6, '0').toUpperCase() } };
};

/**
 * layout_react.json のセル定義から xlsx-js-style のスタイルオブジェクトを生成する
 */
const buildCellStyle = (cellDef) => {
    const style = {};

    // Border
    const border = {};
    if (cellDef.border) {
        if (cellDef.border.top) border.top = parseBorder(cellDef.border.top);
        if (cellDef.border.bottom) border.bottom = parseBorder(cellDef.border.bottom);
        if (cellDef.border.left) border.left = parseBorder(cellDef.border.left);
        if (cellDef.border.right) border.right = parseBorder(cellDef.border.right);
        if (cellDef.border.diagonal) {
            border.diagonal = {
                style: cellDef.border.diagonal.style || "thin",
                color: { rgb: (cellDef.border.diagonal.color || "#000000").replace('#', '').padStart(6, '0').toUpperCase() }
            };
            if (cellDef.border.diagonalUp != null) border.diagonalUp = !!cellDef.border.diagonalUp;
            if (cellDef.border.diagonalDown != null) border.diagonalDown = !!cellDef.border.diagonalDown;
        }
    }
    if (Object.keys(border).length > 0) style.border = border;

    // Font
    const font = {};
    if (cellDef.font) {
        if (cellDef.font.bold) font.bold = true;
        if (cellDef.font.size) font.sz = Math.round(cellDef.font.size);
        if (cellDef.font.color) font.color = { rgb: cellDef.font.color.replace('#', '').padStart(6, '0').toUpperCase() };
    }
    font.name = "BIZ UDゴシック";
    style.font = font;

    // Alignment
    const alignment = {};
    if (cellDef.align) {
        if (cellDef.align.h === 'center') alignment.horizontal = 'center';
        else if (cellDef.align.h === 'right') alignment.horizontal = 'right';
        else alignment.horizontal = 'left';

        if (cellDef.align.v === 'center') alignment.vertical = 'center';
        else if (cellDef.align.v === 'top') alignment.vertical = 'top';
        else alignment.vertical = 'bottom';

        if (cellDef.align.wrap) alignment.wrapText = true;
        if (cellDef.align.textRotation != null) alignment.textRotation = cellDef.align.textRotation;
    }
    if (Object.keys(alignment).length > 0) style.alignment = alignment;

    // Background color
    if (cellDef.bgColor) {
        style.fill = { fgColor: { rgb: cellDef.bgColor.replace('#', '').padStart(6, '0').toUpperCase() } };
    }

    return style;
};

/**
 * 列番号（1始まり）をアルファベットに変換
 */
const colNumToLetter = (n) => {
    let s = '';
    while (n > 0) {
        const r = (n - 1) % 26;
        s = String.fromCharCode(65 + r) + s;
        n = Math.floor((n - 1) / 26);
    }
    return s;
};

/**
 * 列アルファベットを列番号（1始まり）に変換
 */
const letterToColNum = (s) => {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        n = n * 26 + (s.charCodeAt(i) - 64);
    }
    return n;
};

/**
 * xlsx-js-style が未対応の pageSetup（向き・用紙・fitToPage）を
 * fflate で XLSX ZIP の sheet1.xml に直接注入してファイル保存する
 */
function injectPageSetupAndSave(uint8arr, fileName, ps) {
    // ZIP を解凍
    const unzipped = fflate.unzipSync(uint8arr);

    // xl/worksheets/sheet*.xml をすべて取得して処理
    const sheetKeys = Object.keys(unzipped).filter(k => k.match(/xl\/worksheets\/sheet\d+\.xml/));
    if (sheetKeys.length === 0) { console.error('sheet xml not found'); return; }

    sheetKeys.forEach(sheetKey => {
        let xml = new TextDecoder().decode(unzipped[sheetKey]);

        // ① <sheetPr> に fitToPage="1" を追加
        if (xml.includes('<sheetPr')) {
            if (!xml.includes('pageSetUpPr')) {
                // 自己終了タグ <sheetPr ... /> の場合
                if (xml.match(/<sheetPr([^>]*)\/>/)) {
                    xml = xml.replace(/<sheetPr([^>]*)\/>/, (m, attrs) => {
                        return `<sheetPr${attrs}><pageSetUpPr fitToPage="1"/></sheetPr>`;
                    });
                } else {
                    // 通常の開始タグ <sheetPr ...> の場合
                    xml = xml.replace(/<sheetPr([^>]*)>/, (m, attrs) => {
                        return `<sheetPr${attrs}><pageSetUpPr fitToPage="1"/>`;
                    });
                }
            }
        } else {
            // sheetPr 要素自体がない場合は <dimension> の前に挿入
            xml = xml.replace('<dimension', '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension');
        }

        // ② <pageSetup> を挿入
        const pageSetupXml = `<pageSetup paperSize="${ps.paperSize}" orientation="${ps.orientation}" fitToWidth="1" fitToHeight="1" r:id="rId1"/>`;
        if (!xml.includes('<pageSetup')) {
            if (xml.includes('</pageMargins>')) {
                xml = xml.replace('</pageMargins>', `</pageMargins>${pageSetupXml}`);
            } else if (xml.includes('<ignoredErrors')) {
                xml = xml.replace('<ignoredErrors', `${pageSetupXml}<ignoredErrors`);
            } else {
                xml = xml.replace('</worksheet>', `${pageSetupXml}</worksheet>`);
            }
        }

        // 修正した XML を UTF-8 バイト列に戻して ZIP に上書き
        unzipped[sheetKey] = fflate.strToU8(xml);
    });

    // 再圧縮
    const zipped = fflate.zipSync(unzipped);

    // ブラウザでダウンロード
    const blob = new Blob([zipped], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
}

/**
 * 現場名が長い場合に全角10文字（半角を0.5文字換算）相当で切り詰め、末尾に３点リーダーを追加する
 */
const truncateSiteName = (name, maxLength = 10) => {
    if (!name) return '';
    let len = 0;
    let result = '';
    for (let i = 0; i < name.length; i++) {
        const char = name[i];
        const isHalf = char.match(/^[\x20-\x7e\uff61-\uff9f]$/);
        len += isHalf ? 0.5 : 1;
        if (len > maxLength) {
            return result + '…';
        }
        result += char;
    }
    return name;
};

/**
 * 新しい日報の様式（docs/specs/early-overtime-travel.md 決定 #15）に合わせ、
 * テンプレート（layout_react.json）の現場①の「現場名」の下に「出発時間（早出の時のみ記入）」の行を差し込んだレイアウト。
 * 差し込んだ行より下の行番号は 1 つずつ下がる。
 */
const DEPARTURE_ROW = 5; // 差し込む行（1 始まり）。元の 5 行目（現場①の時間）以降が 1 行下がる
const insertDepartureRow = (layout) => {
    const shift = (row) => (row >= DEPARTURE_ROW ? row + 1 : row);
    const cells = {};
    for (const [key, def] of Object.entries(layout.cells)) {
        const match = key.match(/^([A-Z]+)(\d+)$/);
        if (!match) continue;
        const row = shift(Number(match[2]));
        cells[`${match[1]}${row}`] = def ? { ...def, row } : def;
    }
    // 差し込む行は、元の時間の行（5 行目）の罫線・書式を写し、値は空にする
    for (const [key, def] of Object.entries(layout.cells)) {
        const match = key.match(/^([A-Z]+)(\d+)$/);
        if (!match || Number(match[2]) !== DEPARTURE_ROW || !def) continue;
        cells[`${match[1]}${DEPARTURE_ROW}`] = { ...def, row: DEPARTURE_ROW, value: null };
    }
    cells[`B${DEPARTURE_ROW}`] = {
        ...cells[`B${DEPARTURE_ROW}`],
        value: '出発時間\n(早出の時のみ記入)',
        font: { ...(cells[`B${DEPARTURE_ROW}`]?.font || {}), size: 9 },
        align: { ...(cells[`B${DEPARTURE_ROW}`]?.align || {}), wrap: true },
    };

    const mergedCells = [];
    layout.mergedCells.forEach(m => {
        if (m.minRow >= DEPARTURE_ROW) {
            mergedCells.push({ ...m, minRow: m.minRow + 1, maxRow: m.maxRow + 1 });
            // 元の時間の行の結合（B:C、日付ごとの 2 列）を、差し込む行にも作る
            if (m.minRow === DEPARTURE_ROW && m.maxRow === DEPARTURE_ROW) mergedCells.push({ ...m });
        } else if (m.maxRow >= DEPARTURE_ROW) {
            // 現場① の縦書きの見出し（A4:A6）のように、差し込む行をまたぐ結合は 1 行伸ばす
            mergedCells.push({ ...m, maxRow: m.maxRow + 1 });
        } else {
            mergedCells.push(m);
        }
    });

    const rowHeights = {};
    for (const [row, height] of Object.entries(layout.rowHeights)) {
        rowHeights[String(shift(Number(row)))] = height;
    }
    rowHeights[String(DEPARTURE_ROW)] = 22;
    // 1 ページに収めるため、現場①の作業内容の欄を差し込んだ行の分だけ低くする
    const contentRow = String(DEPARTURE_ROW + 2);
    rowHeights[contentRow] = Math.max(60, (rowHeights[contentRow] || 91) - 22);

    return { ...layout, rows: layout.rows + 1, cells, mergedCells, rowHeights };
};
export const reportLayout = insertDepartureRow(layoutData);

// 現場①②③の行（0 始まり）。現場①だけ出発時間の行を持つ
export const SITE_ROWS = [
    { name: 3, departure: 4, time: 5, content: 6 },
    { name: 7, time: 8, content: 9 },
    { name: 10, time: 11, content: 12 },
];
const SUBCONTRACTOR_ROW = 13; // 協力会社（3 行）
export const ALLOWANCE_ROW = 19;     // 作業手当
export const DAILY_TOTAL_ROW = 20;   // 備考

/**
 * 就労日報の単一ワークシートを生成する内部ヘルパー（テストのため export している）
 */
export const createWorkerReportSheet = (workerName, days, recordsData, projects, subcontractorsData, overtimeApprovals = [], workAllowanceApprovals = [], leaveAssignments = [], companyHolidays = [], departures = [], breakSettings = []) => {
    const { rows: ROWS, cells: templateCells, mergedCells, colWidths, rowHeights } = reportLayout;
    const COLS_COUNT = 17; // A〜Q

    // 7曜日の日付列 D, F, H, J, L, N, P → 1-indexed: 4, 6, 8, 10, 12, 14, 16
    const dayMainCols = [4, 6, 8, 10, 12, 14, 16];
    const daySubCols  = [5, 7, 9, 11, 13, 15, 17];

    // ---- データの前処理 ----
    const dateProjectMap = {};
    days.forEach(d => {
        const dayRecords = (recordsData || []).filter(r => r.date === d);
        const projGroups = {};
        dayRecords.forEach(r => {
            const pid = r.ProjectTasks?.projectId || r.project_id;
            if (!projGroups[pid]) {
                const proj = projects.find(p => p.id === pid);
                projGroups[pid] = {
                    projectId: pid,
                    siteName: proj?.siteName || proj?.name || '不明な現場',
                    sumHours: 0,
                    sumOvertime: 0,
                    slots: {},
                };
            }
            const taskName = r.ProjectTasks?.name || '不明な作業';
            const displayName = r.note ? `${taskName}(${r.note})` : taskName;
            projGroups[pid].sumHours += Number(r.hours || 0);
            projGroups[pid].sumOvertime += Number(r.overtime_hours || 0);

            // 時間帯の作成（未設定は空文字）
            const timeSlot = r.start_time && r.end_time 
                ? `${formatTimeDisplay(r.start_time)}～${formatTimeDisplay(r.end_time)}` 
                : '';
            const startTimeRaw = r.start_time || '99:99';

            if (!projGroups[pid].slots[timeSlot]) {
                projGroups[pid].slots[timeSlot] = {
                    startTimeRaw,
                    items: [],
                };
            }
            projGroups[pid].slots[timeSlot].items.push(displayName);
        });

        // 各現場の slots を時間順にソートして配列化
        const projList = Object.values(projGroups).map(group => {
            const sortedSlots = Object.entries(group.slots)
                .map(([timeSlot, data]) => ({
                    timeSlot,
                    startTimeRaw: data.startTimeRaw,
                    items: [...new Set(data.items)] // 重複排除
                }))
                .sort((a, b) => a.startTimeRaw.localeCompare(b.startTimeRaw));

            return {
                projectId: group.projectId,
                siteName: group.siteName,
                sumHours: group.sumHours,
                sumOvertime: group.sumOvertime,
                sortedSlots,
            };
        });

        // 出発時間は現場①の欄にあるので、出発先の現場を先頭にする
        const dep = (departures || []).find(x => x.date === d);
        const depIndex = dep ? projList.findIndex(g => String(g.projectId) === String(dep.project_id)) : -1;
        dateProjectMap[d] = depIndex > 0
            ? [projList[depIndex], ...projList.slice(0, depIndex), ...projList.slice(depIndex + 1)]
            : projList;
    });

    // ---- グリッドをテンプレートの静的値で初期化 ----
    // フォーミュラ(=...)はスキップして空文字にする
    const grid = [];
    for (let R = 0; R < ROWS; R++) {
        const row = [];
        for (let C = 0; C < COLS_COUNT; C++) {
            const key = `${colNumToLetter(C + 1)}${R + 1}`;
            const cellDef = templateCells[key];
            let val = '';
            if (cellDef?.value != null) {
                const v = String(cellDef.value);
                val = v.startsWith('=') ? '' : cellDef.value;
            }
            row.push(val);
        }
        grid.push(row);
    }

    // ---- 動的データでセルを上書き ----
    const startYear = new Date(days[0]).getFullYear();
    const reiwaYear = startYear - 2018;
    grid[0][0] = `就　労　日　報 (R${reiwaYear})`;

    // Row 1: 作業者名 (M1 = index[0][12])
    grid[0][12] = workerName;

    // Row 2: 日付
    days.forEach((d, i) => {
        const parts = d.split('-');
        grid[1][dayMainCols[i] - 1] = `${parseInt(parts[1])}/${parseInt(parts[2])}`;
        grid[1][daySubCols[i] - 1] = '';
    });

    // Row 3: 曜日（テンプレートの値をそのまま使用するが、実際の曜日に合わせて上書き）
    const DOW_LABELS = ['(日)', '(月)', '(火)', '(水)', '(木)', '(金)', '(土)'];
    days.forEach((d, i) => {
        const dow = new Date(d).getDay();
        grid[2][dayMainCols[i] - 1] = DOW_LABELS[dow];
        grid[2][daySubCols[i] - 1] = '';
    });

    // Rows 4-13: 現場①②③ブロック（データ列をクリア後、実績で埋める）
    for (let g = 0; g < 3; g++) {
        const rowsOf = SITE_ROWS[g];
        // データ列をクリア
        for (let di = 0; di < 7; di++) {
            const mc = dayMainCols[di] - 1;
            const sc = daySubCols[di] - 1;
            [rowsOf.name, rowsOf.departure, rowsOf.time, rowsOf.content].forEach(r => {
                if (r === undefined) return;
                grid[r][mc] = ''; grid[r][sc] = '';
            });
        }
        // 現場①の出発時間（会社を出た時刻。"6:00" の形）
        if (rowsOf.departure !== undefined) {
            days.forEach((d, i) => {
                const dep = (departures || []).find(x => x.date === d);
                grid[rowsOf.departure][dayMainCols[i] - 1] = dep
                    ? formatTimeDisplay(dep.departure_time).replace(/^0(\d)/, '$1')
                    : '';
            });
        }
        // 実績データを埋める
        days.forEach((d, i) => {
            const group = dateProjectMap[d][g];
            const mc = dayMainCols[i] - 1;
            if (!group) {
                // 作業実績のない日は現場①に区分（有給 / 休日 など）を表示する
                if (g === 0) {
                    const label = getReportDayOffLabel(d, {
                        hasRecords: dateProjectMap[d].length > 0,
                        leaveAssignments,
                        companyHolidays,
                    });
                    if (label) {
                        grid[rowsOf.name][mc] = label;
                        // 振休の振替元は作業内容の欄に出す
                        if (dateProjectMap[d].length === 0) {
                            grid[rowsOf.content][mc] = getReportSubstituteNotes(d, { leaveAssignments }).join('\n');
                        }
                    }
                } else if (g === dateProjectMap[d].length) {
                    // 作業実績のある日の半日休（有給(午前) など）は、最初の空いている現場欄に出す
                    const halfLabel = getReportHalfDayLeaveLabel(d, { hasRecords: true, leaveAssignments });
                    if (halfLabel) {
                        grid[rowsOf.name][mc] = halfLabel;
                        grid[rowsOf.content][mc] = getReportSubstituteNotes(d, { leaveAssignments, halfDayOnly: true }).join('\n');
                    }
                }
                return;
            }

            grid[rowsOf.name][mc] = truncateSiteName(group.siteName);

            // 時間と作業内容の対応関係を保って改行出力
            const timeSlotLines = group.sortedSlots.map(s => s.timeSlot);
            const taskLines = group.sortedSlots.map(s => s.items.join('、'));
            // 現場欄が 3 つとも埋まっている日の半日休は、現場③の作業内容の後ろに添える
            if (g === 2) {
                const halfLabel = getReportHalfDayLeaveLabel(d, { hasRecords: true, leaveAssignments });
                if (halfLabel) {
                    const notes = getReportSubstituteNotes(d, { leaveAssignments, halfDayOnly: true });
                    taskLines.push(`【${[halfLabel, ...notes].join(' ')}】`);
                }
            }

            grid[rowsOf.time][mc] = timeSlotLines.join('\n');
            grid[rowsOf.content][mc] = taskLines.join('\n');
        });
    }

    // Rows 14-16: 協力会社
    for (let c = 0; c < 3; c++) {
        const row = SUBCONTRACTOR_ROW + c;
        days.forEach((d, i) => {
            const daySubs = (subcontractorsData || []).filter(s => s.date === d);
            const sub = daySubs[c];
            grid[row][dayMainCols[i] - 1] = sub?.company_name || '';
            grid[row][daySubCols[i] - 1]  = sub?.worker_count ? `${sub.worker_count}` : '';
        });
    }

    // Rows 17-19: 使用材料（データなし、テンプレートの空セルのまま）

    // Row 20: 作業手当（承認が要る時間外の合計 + 手当対象作業の「作業名 実働h」を併記）
    days.forEach((d, i) => {
        const dayRecords = (recordsData || []).filter(r => r.date === d);
        const dayDepartures = (departures || []).filter(x => x.date === d);
        const allowanceLines = buildWorkAllowanceLines(dayRecords, d, workAllowanceApprovals);

        // 早出は出さず、職長の承認が要る時間外を「残業」として出す。承認サインは残業の承認者
        const overtime = buildDayOvertimeLines(dayRecords, d, overtimeApprovals, dayDepartures);
        const lines = [...overtime.lines];
        let approverName = overtime.approverName;
        lines.push(...allowanceLines);

        // 承認サインが未設定なら、作業手当の承認者名で補完する
        if (!approverName) {
            const allowanceProjectIds = [...new Set(
                dayRecords.filter(r => r.work_allowance).map(r => String(r.project_id))
            )];
            const approvedAllowanceRow = (workAllowanceApprovals || []).find(a =>
                allowanceProjectIds.includes(String(a.project_id)) &&
                a.date === d && a.status === 'approved' && a.approved_by
            );
            if (approvedAllowanceRow) approverName = approvedAllowanceRow.approved_by;
        }

        grid[ALLOWANCE_ROW][dayMainCols[i] - 1] = lines.join('\n');
        grid[ALLOWANCE_ROW][daySubCols[i] - 1]  = approverName;
    });

    // Row 21: 備考（実働時間 + 人工数サマリー）。会社出発からの移動時間も含める。
    // 休憩を変更した日は、日計の下に休憩変更を添える（印刷・PDF と同じ buildBreakNotes）
    const breakNotes = buildBreakNotes({ days, recordsData, departures, breakSettings });
    days.forEach((d, i) => {
        const dayRecords = (recordsData || []).filter(r => r.date === d);
        const travel = (departures || []).filter(x => x.date === d).reduce((sum, x) => sum + (Number(x.travel_hours) || 0), 0);
        const dayTotal = dayRecords.reduce((sum, r) => sum + Number(r.hours || 0), 0) + travel;
        const breakNote = breakNotes[i];
        grid[DAILY_TOTAL_ROW][dayMainCols[i] - 1] = dayTotal > 0
            ? `${dayTotal.toFixed(1)}h (${calculateNinku(dayTotal, d)}人工)${breakNote ? `
${breakNote}` : ''}` : '';
        grid[DAILY_TOTAL_ROW][daySubCols[i] - 1]  = '';
    });

    // ---- ワークシートを構築 ----
    const ws = xlsx.utils.aoa_to_sheet(grid);

    // ---- layout_react.json のスタイルを全セルに適用 ----
    for (const [key, cellDef] of Object.entries(templateCells)) {
        if (!cellDef) continue;
        const match = key.match(/^([A-Z]+)(\d+)$/);
        if (!match) continue;
        const colNum = letterToColNum(match[1]);
        const rowNum = parseInt(match[2]);
        if (rowNum > ROWS || colNum > COLS_COUNT) continue;

        const cellRef = xlsx.utils.encode_cell({ r: rowNum - 1, c: colNum - 1 });
        if (!ws[cellRef]) ws[cellRef] = { t: 's', v: '' };
        const style = buildCellStyle(cellDef);

        // 時間セル (6, 9, 12) と 作業内容セル (7, 10, 13)、作業手当セル (20) の
        // D, F, H, J, L, N, P 列について wrapText を強制適用（1 始まり。出発時間の行を差し込んだ後の行番号）
        const isTargetRow = [SITE_ROWS[0].time, SITE_ROWS[0].content, SITE_ROWS[1].time, SITE_ROWS[1].content,
            SITE_ROWS[2].time, SITE_ROWS[2].content, ALLOWANCE_ROW, DAILY_TOTAL_ROW].map(r => r + 1).includes(rowNum);
        const isTargetCol = dayMainCols.includes(colNum);
        if (isTargetRow && isTargetCol) {
            if (!style.alignment) style.alignment = {};
            style.alignment.wrapText = true;

            // 3行以上（改行が2つ以上）ある場合は、フォントサイズを 8 に変更する
            const cellValue = ws[cellRef].v || '';
            const lineCount = String(cellValue).split('\n').length;
            if (lineCount >= 3) {
                if (!style.font) style.font = {};
                style.font.sz = 8;
            } else if (rowNum === DAILY_TOTAL_ROW + 1 && lineCount === 2) {
                // 備考に休憩変更を添えた日は、休憩変更が折り返しても行の高さに収まるよう少し小さくする
                if (!style.font) style.font = {};
                style.font.sz = 9;
            }
        }

        ws[cellRef].s = style;
    }

    // ---- セル結合: layout_react.json の mergedCells をそのまま使用 ----
    ws['!merges'] = mergedCells.map(m => ({
        s: { r: m.minRow - 1, c: m.minCol - 1 },
        e: { r: m.maxRow - 1, c: Math.min(m.maxCol, COLS_COUNT) - 1 },
    }));

    // ---- 列幅: wpx でピクセル値を直接指定（wch 近似変換より正確） ----
    const COL_LETTERS = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q'];
    ws['!cols'] = COL_LETTERS.map(l => ({
        wpx: colWidths[l] || 64,
    }));

    // ---- 行高さ: hpx でピクセル値を直接指定（pt 近似変換より正確） ----
    ws['!rows'] = [];
    for (let r = 1; r <= ROWS; r++) {
        const hpx = rowHeights[String(r)] || rowHeights[r] || 20;
        ws['!rows'].push({ hpx });
    }

    // ---- 余白（xlsx-js-style が対応している唯一の印刷設定） ----
    const ps = reportLayout.pageSetup;
    ws['!margins'] = {
        left:   ps.margins.left_mm   / 25.4,
        right:  ps.margins.right_mm  / 25.4,
        top:    ps.margins.top_mm    / 25.4,
        bottom: ps.margins.bottom_mm / 25.4,
        header: ps.margins.header_mm / 25.4,
        footer: ps.margins.footer_mm / 25.4,
    };

    return { ws, ps };
};

/**
 * 就労日報のExcel出力を生成
 * layout_react.json のレイアウト（罫線・フォント・結合・サイズ）を忠実に再現する
 */
export const generateWorkerReportExcel = (workerName, weekPrefix, days, recordsData, projects, subcontractorsData, departures = []) => {
    const { ws, ps } = createWorkerReportSheet(workerName, days, recordsData, projects, subcontractorsData, [], [], [], [], departures);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, '就労日報');

    // ---- xlsx-js-style は pageSetup(向き・用紙・fitToPage)を未サポートのため
    //      fflate で XLSX ZIP を解凍し sheet*.xml に直接 XML を注入する ----
    const raw = xlsx.write(wb, { bookType: 'xlsx', type: 'array' });
    injectPageSetupAndSave(new Uint8Array(raw), `${workerName}_就労日報_${weekPrefix}.xlsx`, ps);
};

/**
 * 複数名分の就労日報をまとめて1つのブック（各作業員名シート）で出力する
 */
export const generateMultipleWorkersReportExcel = (workersDataList, weekPrefix) => {
    if (!workersDataList || workersDataList.length === 0) return;

    const wb = xlsx.utils.book_new();
    let globalPs = null;

    workersDataList.forEach(data => {
        const { workerName, days, recordsData, projects, subcontractorsData, overtimeApprovals, workAllowanceApprovals, leaveAssignments, companyHolidays, departures, breakSettings } = data;
        const { ws, ps } = createWorkerReportSheet(workerName, days, recordsData, projects, subcontractorsData, overtimeApprovals, workAllowanceApprovals, leaveAssignments, companyHolidays, departures, breakSettings);
        // シート名は作業員名にする（Excelのシート名制限31字に収まるようにスライス）
        const sheetName = workerName.slice(0, 31);
        xlsx.utils.book_append_sheet(wb, ws, sheetName);
        if (!globalPs) globalPs = ps;
    });

    const raw = xlsx.write(wb, { bookType: 'xlsx', type: 'array' });
    
    // ファイル名（単一の場合は作業員名、複数の場合は「N名分_就労日報」とする）
    let fileName = '';
    if (workersDataList.length === 1) {
        fileName = `${workersDataList[0].workerName}_就労日報_${weekPrefix}.xlsx`;
    } else {
        fileName = `${workersDataList.length}名分_就労日報_${weekPrefix}.xlsx`;
    }

    injectPageSetupAndSave(new Uint8Array(raw), fileName, globalPs);
};

