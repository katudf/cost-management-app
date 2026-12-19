/**
 * 仕入先台帳（SupplierLedgerEntries）の純関数（docs/specs/supplier-ledger.md）。
 * - 元のシステムの「仕入明細表」（Excel / CSV）の解析: 年のない「MM/DD」を出力期間から補う
 * - 仕入先ごとの差引残高の計算と、元データの差引残高（source_balance）との照合
 * - 取込前の確認画面に出す集計・既存データとの重なりの検出
 */
import { SUPPLIER_LEDGER_ENTRY_TYPE } from './constants';
import { normalizeCsvDate } from './purchaseLedgerCsv';

const pad2 = (n) => String(n).padStart(2, '0');
const REIWA_OFFSET = 2018; // 令和1年 = 2019年

const toIso = (y, m, d) => {
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    const dt = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(dt.getTime()) || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) return null;
    return iso;
};

/**
 * 「令和4年01月01日～令和4年12月31日」のような出力期間を読む（ファイル名など）。
 * 区切りは ～ 〜 ~ - のどれでもよい。全角数字も読む。
 * @param {string} text
 * @returns {{start: string, end: string}|null} YYYY-MM-DD。読めない・前後が逆なら null
 */
export const parseReiwaPeriod = (text) => {
    if (!text) return null;
    const s = String(text).normalize('NFKC');
    const m = s.match(/令和(\d{1,2})年(\d{1,2})月(\d{1,2})日\s*[～〜~\-ー－]\s*令和(\d{1,2})年(\d{1,2})月(\d{1,2})日/);
    if (!m) return null;
    const start = toIso(REIWA_OFFSET + Number(m[1]), Number(m[2]), Number(m[3]));
    const end = toIso(REIWA_OFFSET + Number(m[4]), Number(m[5]), Number(m[6]));
    if (!start || !end || start > end) return null;
    return { start, end };
};

/** 期間が 1 年（366 日）以内か。年のない日付を一意に決められるのはこの場合だけ */
export const isPeriodWithinOneYear = (period) => {
    if (!period?.start || !period?.end) return false;
    const days = (Date.parse(`${period.end}T00:00:00Z`) - Date.parse(`${period.start}T00:00:00Z`)) / 86400000;
    return days >= 0 && days <= 365;
};

/**
 * 年のない「MM/DD」（または年付きの日付・Excel のシリアル値）を出力期間に当てはめて YYYY-MM-DD にする。
 * 期間内に当たる年が 1 つに決まるときだけ返す。
 * @param {*} raw セルの値
 * @param {{start: string, end: string}|null} period 出力期間
 * @returns {string|null}
 */
export const resolveLedgerDate = (raw, period) => {
    if (raw === null || raw === undefined) return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
        return toIso(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
    }
    const s = String(raw).normalize('NFKC').trim();
    if (!s) return null;
    const md = s.match(/^(\d{1,2})[/\-.月](\d{1,2})日?$/);
    if (!md) {
        // 年付きの日付・シリアル値はそのまま読む
        return normalizeCsvDate(s);
    }
    if (!period || !isPeriodWithinOneYear(period)) return null;
    const month = Number(md[1]);
    const day = Number(md[2]);
    const startYear = Number(period.start.slice(0, 4));
    const endYear = Number(period.end.slice(0, 4));
    const hits = [];
    for (let y = startYear; y <= endYear; y++) {
        const iso = toIso(y, month, day);
        if (iso && iso >= period.start && iso <= period.end) hits.push(iso);
    }
    return hits.length === 1 ? hits[0] : null;
};

const normHeader = (h) => String(h ?? '').normalize('NFKC').replace(/\s+/g, '');

// 仕入明細表の見出し → 列。見出しは完全一致で探す（「単価」と「単位」、「税抜金額」と「税込金額」を取り違えない）
const DETAIL_HEADERS = {
    entry_date: ['日付', '月/日'],
    supplier_code: ['仕入先CD', '仕入先コード'],
    supplier_name: ['仕入先名', '仕入先'],
    project_code: ['工事CD', '工事コード'],
    project_name: ['工事名'],
    item_name: ['名称', '品名'],
    spec: ['仕様'],
    quantity: ['数量'],
    unit: ['単位'],
    unit_price: ['単価'],
    amount_excl_tax: ['税抜金額', '税抜'],
    tax_amount: ['消費税', '消費税額'],
    amount_incl_tax: ['税込金額', '税込'],
    cost_element: ['要素'],
};

/**
 * 見出し行から列の位置を決める。見つからない列は -1
 * @param {Array} headerCells
 * @returns {Record<string, number>}
 */
export const buildDetailColMap = (headerCells) => {
    const cells = (headerCells || []).map(normHeader);
    const map = {};
    for (const [key, names] of Object.entries(DETAIL_HEADERS)) {
        map[key] = cells.findIndex((c) => names.includes(c));
    }
    return map;
};

const isHeaderRow = (row) => {
    const map = buildDetailColMap(row);
    return map.entry_date >= 0 && map.supplier_name >= 0;
};

const cellText = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s === '' ? null : s;
};

const isBlankRow = (row) => !row || row.every((v) => cellText(v) === null);

/**
 * 数値のセルを読む。カンマ・円記号・空白を許し、全角数字と「△1,000」「▲1,000」（マイナス）も読む。
 * @param {*} raw
 * @returns {{value: number|null, ok: boolean}} 空なら value=null・ok=true。数値として読めない文字なら ok=false
 */
export const parseLedgerNumber = (raw) => {
    if (raw === null || raw === undefined) return { value: null, ok: true };
    if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw, ok: true } : { value: null, ok: false };
    const s = String(raw).normalize('NFKC').replace(/[,¥\\\s円]/g, '').replace(/^[△▲]/, '-').replace(/^−/, '-');
    if (s === '') return { value: null, ok: true };
    const n = Number(s);
    return Number.isFinite(n) ? { value: n, ok: true } : { value: null, ok: false };
};

const NUMBER_KEYS = ['quantity', 'unit_price', 'amount_excl_tax', 'tax_amount', 'amount_incl_tax'];
const NUMBER_LABELS = { quantity: '数量', unit_price: '単価', amount_excl_tax: '税抜金額', tax_amount: '消費税', amount_incl_tax: '税込金額' };

/**
 * 仕入明細表の行配列（Excel の sheet_to_json(header:1) や parseCsv の結果）を台帳の行にする。
 * 仕入明細表には支払の行がないので、区分はすべて「仕入」。
 *
 * @param {Array<Array>} rows 1 行目からの行配列
 * @param {object} options
 * @param {{start: string, end: string}|null} options.period 出力期間（年のない日付を補う）
 * @param {string} [options.sourceFile] ファイル名（source_file に入れる）
 * @returns {{entries: Array<object>, errors: Array<{row: number, message: string}>, headerFound: boolean}}
 *   entries の source_row はシートの行番号（1 始まり）。sort_order はファイル内の順番
 */
export const parseSupplierDetailRows = (rows, { period, sourceFile = null } = {}) => {
    const entries = [];
    const errors = [];
    const headerIndex = (rows || []).findIndex(isHeaderRow);
    if (headerIndex < 0) return { entries, errors, headerFound: false };
    const col = buildDetailColMap(rows[headerIndex]);
    const get = (row, key) => (col[key] >= 0 ? row[col[key]] : null);

    for (let i = headerIndex + 1; i < rows.length; i++) {
        const row = rows[i];
        if (isBlankRow(row)) continue;
        const sheetRow = i + 1;
        const supplierName = cellText(get(row, 'supplier_name'));
        const rawDate = get(row, 'entry_date');
        // 合計行（仕入先名も日付もない・「合計」とある）は読み飛ばす
        if (!supplierName && row.some((v) => String(v ?? '').replace(/\s+/g, '').includes('合計'))) continue;
        const entryDate = resolveLedgerDate(rawDate, period);
        if (!supplierName) {
            errors.push({ row: sheetRow, message: '仕入先名がありません' });
            continue;
        }
        if (!entryDate) {
            errors.push({
                row: sheetRow,
                message: cellText(rawDate)
                    ? `日付「${cellText(rawDate)}」の年を決められません（出力期間を確かめてください）`
                    : '日付がありません',
            });
            continue;
        }
        const nums = {};
        const badNum = NUMBER_KEYS.find((k) => {
            const r = parseLedgerNumber(get(row, k));
            nums[k] = r.value;
            return !r.ok;
        });
        if (badNum) {
            errors.push({ row: sheetRow, message: `${NUMBER_LABELS[badNum]}「${cellText(get(row, badNum))}」を数値として読めません` });
            continue;
        }
        entries.push({
            entry_date: entryDate,
            entry_type: SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE,
            cost_element: cellText(get(row, 'cost_element')),
            supplier_code: cellText(get(row, 'supplier_code')),
            supplier_name: supplierName,
            project_code: cellText(get(row, 'project_code')),
            project_name: cellText(get(row, 'project_name')),
            item_name: cellText(get(row, 'item_name')),
            spec: cellText(get(row, 'spec')),
            quantity: nums.quantity,
            unit: cellText(get(row, 'unit')),
            unit_price: nums.unit_price,
            amount_excl_tax: nums.amount_excl_tax,
            tax_amount: nums.tax_amount,
            amount_incl_tax: nums.amount_incl_tax,
            payment_amount: null,
            source_balance: null,
            sort_order: entries.length + 1,
            source_file: sourceFile,
            source_row: sheetRow,
        });
    }
    return { entries, errors, headerFound: true };
};

/** 台帳の並び順（仕入先 → 日付 → sort_order → id）で比べる */
export const compareLedgerOrder = (a, b) => {
    if (a.supplier_name !== b.supplier_name) return (a.supplier_name || '').localeCompare(b.supplier_name || '', 'ja');
    if (a.entry_date !== b.entry_date) return a.entry_date < b.entry_date ? -1 : 1;
    const so = (a.sort_order ?? 0) - (b.sort_order ?? 0);
    if (so !== 0) return so;
    return (a.id ?? 0) - (b.id ?? 0);
};

/** 1 行が残高に与える増減（税込金額 − 支払金額） */
export const ledgerDelta = (entry) => (Number(entry.amount_incl_tax) || 0) - (Number(entry.payment_amount) || 0);

/**
 * 仕入先ごとに差引残高を計算する。残高は全期間を通して足し上げる（絞り込みの前の全行を渡すこと）。
 * @param {Array<object>} entries
 * @returns {Map<number, {balance: number, mismatch: boolean}>} id → 残高。
 *   mismatch は元データの差引残高（source_balance）があり、計算と合わない行
 */
export const computeRunningBalances = (entries) => {
    const result = new Map();
    const sorted = [...(entries || [])].sort(compareLedgerOrder);
    let current = null;
    let balance = 0;
    for (const e of sorted) {
        if (e.supplier_name !== current) {
            current = e.supplier_name;
            balance = 0;
        }
        balance += ledgerDelta(e);
        // 浮動小数の誤差を残さない（金額は円、数量×単価で小数が出ることはあるが残高は円で比べる）
        balance = Math.round(balance * 100) / 100;
        const src = e.source_balance;
        const mismatch = src !== null && src !== undefined && src !== '' && Number(src) !== balance;
        result.set(e.id, { balance, mismatch });
    }
    return result;
};

/**
 * 合計（税抜・消費税・税込・支払）
 * @param {Array<object>} entries
 */
export const sumLedger = (entries) => {
    const t = { excl: 0, tax: 0, incl: 0, payment: 0 };
    for (const e of entries || []) {
        t.excl += Number(e.amount_excl_tax) || 0;
        t.tax += Number(e.tax_amount) || 0;
        t.incl += Number(e.amount_incl_tax) || 0;
        t.payment += Number(e.payment_amount) || 0;
    }
    return t;
};

/**
 * 取込前の確認画面に出す集計。
 * @param {Array<object>} entries 取り込む行
 * @param {Array<{id: number, project_code?: string|null}>} projects 現場（工事コードとの一致を数える）
 * @returns {{count: number, minDate: string|null, maxDate: string|null, linked: number,
 *   unmatchedCodes: Array<{code: string, count: number}>,
 *   suppliers: Array<{name: string, count: number, incl: number, minDate: string, maxDate: string}>}}
 */
export const summarizeImport = (entries, projects = []) => {
    const codes = new Set((projects || []).map((p) => (p.project_code || '').trim()).filter(Boolean));
    const bySupplier = new Map();
    const unmatched = new Map();
    let minDate = null;
    let maxDate = null;
    let linked = 0;
    for (const e of entries || []) {
        if (!minDate || e.entry_date < minDate) minDate = e.entry_date;
        if (!maxDate || e.entry_date > maxDate) maxDate = e.entry_date;
        const code = (e.project_code || '').trim();
        if (code && codes.has(code)) linked++;
        else if (code) unmatched.set(code, (unmatched.get(code) || 0) + 1);
        const s = bySupplier.get(e.supplier_name) || { name: e.supplier_name, count: 0, incl: 0, minDate: e.entry_date, maxDate: e.entry_date };
        s.count++;
        s.incl += Number(e.amount_incl_tax) || 0;
        if (e.entry_date < s.minDate) s.minDate = e.entry_date;
        if (e.entry_date > s.maxDate) s.maxDate = e.entry_date;
        bySupplier.set(e.supplier_name, s);
    }
    return {
        count: (entries || []).length,
        minDate,
        maxDate,
        linked,
        unmatchedCodes: [...unmatched.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
        suppliers: [...bySupplier.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja')),
    };
};

/**
 * すでにある行のうち、取り込む行と「同じ仕入先・取込期間内・区分が仕入」のもの（二重取込の候補）。
 * 仕入明細表には支払の行がないので、支払の行は重なりに数えない（置き換えでも消さない）。
 * @param {Array<object>} existing すでにある行
 * @param {Array<object>} entries 取り込む行
 * @param {{start: string, end: string}|null} period 取込期間（なければ取り込む行の最小〜最大日付）
 * @returns {Array<object>} 重なる既存の行
 */
export const findOverlappingEntries = (existing, entries, period) => {
    if (!entries || entries.length === 0) return [];
    let start = period?.start;
    let end = period?.end;
    if (!start || !end) {
        const dates = entries.map((e) => e.entry_date).sort();
        start = dates[0];
        end = dates[dates.length - 1];
    }
    const suppliers = new Set(entries.map((e) => e.supplier_name));
    return (existing || []).filter((e) =>
        e.entry_type === SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE
        && suppliers.has(e.supplier_name)
        && e.entry_date >= start
        && e.entry_date <= end);
};

/**
 * 仕入先名を照らすための形（NFKC・会社の種類を略号に・空白を除く）。
 * 台帳 PDF の「㈱山喜」と仕入明細表の「(株)山喜」「株式会社山喜」を同じにする（scripts/supplier-ledger-migrate.py の supplier_key と同じ規則）
 * @param {string} name
 */
export const supplierNameKey = (name) => {
    let s = String(name || '').normalize('NFKC');
    for (const [a, b] of [['株式会社', '(株)'], ['有限会社', '(有)'], ['合同会社', '(同)'], ['一般社団法人', '(一社)']]) {
        s = s.split(a).join(b);
    }
    return s.replace(/\s+/g, '');
};

/**
 * 取り込む行の仕入先名を、すでにある台帳の仕入先名にそろえる（同じ仕入先が 2 つに分かれないように）。
 * 仕入先CDが同じ既存の仕入先（名前が 1 つに決まるもの）を先に、なければ supplierNameKey が同じ既存の仕入先に合わせる。
 * @param {Array<object>} entries 取り込む行
 * @param {Array<object>} existing すでにある行
 * @returns {{entries: Array<object>, renamed: Array<{from: string, to: string, count: number}>}}
 */
export const alignSupplierNames = (entries, existing) => {
    const byCode = new Map();
    const byKey = new Map();
    for (const e of existing || []) {
        if (e.supplier_code) {
            const set = byCode.get(e.supplier_code) || new Set();
            set.add(e.supplier_name);
            byCode.set(e.supplier_code, set);
        }
        const key = supplierNameKey(e.supplier_name);
        const set = byKey.get(key) || new Set();
        set.add(e.supplier_name);
        byKey.set(key, set);
    }
    const one = (set) => (set && set.size === 1 ? [...set][0] : null);
    const renamed = new Map();
    const out = (entries || []).map((e) => {
        const to = (e.supplier_code && one(byCode.get(e.supplier_code))) || one(byKey.get(supplierNameKey(e.supplier_name)));
        if (!to || to === e.supplier_name) return e;
        const k = `${e.supplier_name}\u0000${to}`;
        const r = renamed.get(k) || { from: e.supplier_name, to, count: 0 };
        r.count++;
        renamed.set(k, r);
        return { ...e, supplier_name: to };
    });
    return { entries: out, renamed: [...renamed.values()] };
};

/**
 * 置き換えで消える既存の行から、取り込む行へ 要素・並び順・元の差引残高 を引き継ぐ。
 * 仕入先・日付・税込金額・数量が同じ行を 1 対 1 で対応させる（台帳 PDF から付けた要素などを失わないため）。
 * @param {Array<object>} entries 取り込む行
 * @param {Array<object>} replaced 置き換えで消える既存の行
 * @returns {{entries: Array<object>, carried: number}} carried は引き継げた行数
 */
export const carryOverReplacedFields = (entries, replaced) => {
    const pool = new Map();
    const keyOf = (e) => [e.supplier_name, e.entry_date, Number(e.amount_incl_tax ?? NaN), Number(e.quantity ?? NaN)].join('\u0000');
    for (const r of [...(replaced || [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.id ?? 0) - (b.id ?? 0))) {
        const k = keyOf(r);
        if (!pool.has(k)) pool.set(k, []);
        pool.get(k).push(r);
    }
    let carried = 0;
    const out = (entries || []).map((e) => {
        const list = pool.get(keyOf(e));
        const old = list && list.shift();
        if (!old) return e;
        carried++;
        return {
            ...e,
            cost_element: e.cost_element ?? old.cost_element ?? null,
            source_balance: e.source_balance ?? old.source_balance ?? null,
            sort_order: old.sort_order ?? e.sort_order,
        };
    });
    return { entries: out, carried };
};
