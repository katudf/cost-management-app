import React, { useCallback, useMemo, useRef, useState } from 'react';
import { BookOpen, Loader2, Plus, Upload, Edit3, Trash2, X, ChevronLeft, ChevronRight, AlertTriangle, RotateCcw } from 'lucide-react';
import {
    useSupplierLedger,
    insertSupplierLedgerEntry,
    insertSupplierLedgerEntries,
    updateSupplierLedgerEntry,
    deleteSupplierLedgerEntries,
    SUPPLIER_LEDGER_CHUNK_SIZE,
} from '../../hooks/useSupplierLedger';
import { useToast } from '../Toast';
import { useConfirm } from '../ConfirmProvider';
import IconButton from '../IconButton';
import Modal from '../Modal';
import {
    SUPPLIER_LEDGER_ENTRY_TYPE,
    SUPPLIER_LEDGER_ENTRY_TYPE_LIST,
    SUPPLIER_LEDGER_COST_ELEMENT_LIST,
} from '../../utils/constants';
import {
    computeRunningBalances,
    compareLedgerOrder,
    sumLedger,
    parseReiwaPeriod,
    isPeriodWithinOneYear,
    parseSupplierDetailRows,
    summarizeImport,
    findOverlappingEntries,
    alignSupplierNames,
    carryOverReplacedFields,
} from '../../utils/supplierLedger';
import { readLedgerFileRows } from '../../utils/supplierLedgerFile';
import { importFileSizeError } from '../../utils/importFileLimit';
import { useDiscardConfirm } from '../../hooks/useUnsavedGuard';
import { isFormChanged } from '../../utils/unsavedGuard';
import { errorReason } from '../../utils/errorMessage';

const PAGE_SIZE = 100;

const fmtYen = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('ja-JP'));
const fmtNum = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('ja-JP', { maximumFractionDigits: 3 }));

const EMPTY_FORM = {
    entry_date: '',
    entry_type: SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE,
    cost_element: '',
    supplier_code: '',
    supplier_name: '',
    project_code: '',
    project_name: '',
    item_name: '',
    spec: '',
    quantity: '',
    unit: '',
    unit_price: '',
    amount_excl_tax: '',
    tax_amount: '',
    amount_incl_tax: '',
    payment_amount: '',
    note: '',
};
const TEXT_KEYS = ['cost_element', 'supplier_code', 'supplier_name', 'project_code', 'project_name', 'item_name', 'spec', 'unit', 'note'];
const NUM_KEYS = ['quantity', 'unit_price', 'amount_excl_tax', 'tax_amount', 'amount_incl_tax', 'payment_amount'];

const toFormValue = (v) => (v === null || v === undefined ? '' : String(v));

/** フォームの値を DB の行にする（'' → null、数値化）。税込が空で税抜があれば 税抜＋消費税 */
const formToRow = (form) => {
    const row = { entry_date: form.entry_date, entry_type: form.entry_type };
    for (const k of TEXT_KEYS) row[k] = form[k].trim() === '' ? null : form[k].trim();
    for (const k of NUM_KEYS) row[k] = form[k] === '' ? null : Number(form[k]);
    if (row.amount_incl_tax === null && row.amount_excl_tax !== null) {
        row.amount_incl_tax = row.amount_excl_tax + (row.tax_amount || 0);
    }
    return row;
};

const Field = ({ label, children, hint }) => (
    <label className="block">
        <span className="block text-xs font-bold text-slate-600 mb-1">{label}</span>
        {children}
        {hint && <span className="block text-[11px] text-slate-400 mt-0.5">{hint}</span>}
    </label>
);
const inputCls = 'w-full px-2 py-1.5 border border-slate-300 rounded text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none';

/** 1 行の登録・編集 */
const EntryModal = ({ initial, suppliers, onClose, onSave, isSaving }) => {
    const [form, setForm] = useState(initial);
    const confirmDiscard = useDiscardConfirm();
    const requestClose = async () => {
        if (!isSaving && await confirmDiscard(isFormChanged(initial, form))) onClose();
    };
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const isPayment = form.entry_type !== SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE;
    const canSave = form.entry_date && form.supplier_name.trim();
    return (
        <Modal
            label={initial.id ? '仕入先台帳の行を編集' : '仕入先台帳に登録'}
            onClose={requestClose}
            closeOnBackdrop={false}
            overlayClassName="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
            className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto"
        >
            <div className="flex items-center justify-between p-4 border-b border-slate-200">
                <h3 className="font-bold text-slate-800">{initial.id ? '仕入先台帳の行を編集' : '仕入先台帳に登録'}</h3>
                <IconButton label="閉じる" onClick={requestClose}><X size={18} /></IconButton>
            </div>
            <div className="p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
                <Field label="日付 *"><input type="date" value={form.entry_date} onChange={set('entry_date')} className={inputCls} /></Field>
                <Field label="区分">
                    <select value={form.entry_type} onChange={set('entry_type')} className={inputCls}>
                        {SUPPLIER_LEDGER_ENTRY_TYPE_LIST.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                </Field>
                <Field label="要素">
                    <input list="supplier-ledger-elements" value={form.cost_element} onChange={set('cost_element')} className={inputCls} />
                    <datalist id="supplier-ledger-elements">
                        {SUPPLIER_LEDGER_COST_ELEMENT_LIST.map((e) => <option key={e} value={e} />)}
                    </datalist>
                </Field>
                <Field label="仕入先CD"><input value={form.supplier_code} onChange={set('supplier_code')} className={inputCls} /></Field>
                <div className="col-span-2">
                    <Field label="仕入先名 *">
                        <input list="supplier-ledger-suppliers" value={form.supplier_name} onChange={set('supplier_name')} className={inputCls} />
                        <datalist id="supplier-ledger-suppliers">
                            {suppliers.map((s) => <option key={s} value={s} />)}
                        </datalist>
                    </Field>
                </div>
                <Field label="工事CD" hint="現場の工事コードと同じなら自動で紐付きます">
                    <input value={form.project_code} onChange={set('project_code')} className={inputCls} />
                </Field>
                <Field label="工事名"><input value={form.project_name} onChange={set('project_name')} className={inputCls} /></Field>
                <div className="col-span-2"><Field label="名称"><input value={form.item_name} onChange={set('item_name')} className={inputCls} /></Field></div>
                <Field label="仕様"><input value={form.spec} onChange={set('spec')} className={inputCls} /></Field>
                <Field label="単位"><input value={form.unit} onChange={set('unit')} className={inputCls} /></Field>
                {/* 返品・値引きでマイナスを入れるため、金額・数量に min="0" は付けない */}
                <Field label="数量"><input type="number" step="any" value={form.quantity} onChange={set('quantity')} className={inputCls} /></Field>
                <Field label="単価"><input type="number" step="any" value={form.unit_price} onChange={set('unit_price')} className={inputCls} /></Field>
                <Field label="税抜金額"><input type="number" step="any" value={form.amount_excl_tax} onChange={set('amount_excl_tax')} className={inputCls} /></Field>
                <Field label="消費税"><input type="number" step="any" value={form.tax_amount} onChange={set('tax_amount')} className={inputCls} /></Field>
                <Field label="税込金額" hint="空なら 税抜＋消費税 で入ります">
                    <input type="number" step="any" value={form.amount_incl_tax} onChange={set('amount_incl_tax')} className={inputCls} />
                </Field>
                <Field label={isPayment ? '支払金額 *' : '支払金額'} hint="振込・現金・手形などの行に入れます">
                    <input type="number" step="any" value={form.payment_amount} onChange={set('payment_amount')} className={inputCls} />
                </Field>
                <div className="col-span-2 md:col-span-4"><Field label="メモ"><input value={form.note} onChange={set('note')} className={inputCls} /></Field></div>
            </div>
            <div className="flex justify-end gap-2 p-4 border-t border-slate-200">
                <button type="button" onClick={requestClose} className="px-4 py-2 rounded border border-slate-300 text-sm font-bold text-slate-600 hover:bg-slate-50">やめる</button>
                <button
                    type="button"
                    disabled={!canSave || isSaving}
                    onClick={() => onSave(form)}
                    className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold flex items-center gap-1"
                >
                    {isSaving && <Loader2 size={14} className="animate-spin" />} 保存
                </button>
            </div>
        </Modal>
    );
};

/** 仕入明細表（Excel / CSV）の取込: ファイル → 期間 → 確認 → 登録 */
const ImportModal = ({ file, rows, existing, projects, onClose, onDone }) => {
    const { showToast } = useToast();
    const initialPeriod = parseReiwaPeriod(file.name);
    const [start, setStart] = useState(initialPeriod?.start || '');
    const [end, setEnd] = useState(initialPeriod?.end || '');
    const [mode, setMode] = useState('replace');
    const [isRunning, setIsRunning] = useState(false);
    const [progress, setProgress] = useState(null);

    const period = start && end && start <= end ? { start, end } : null;
    const periodOk = period && isPeriodWithinOneYear(period);
    const parsed = useMemo(
        () => parseSupplierDetailRows(rows, { period: periodOk ? period : null, sourceFile: file.name }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [rows, start, end, file.name]
    );
    // 期間の外の行（年付きの日付で入っていた行）も読めないものとして数える
    const outside = period ? parsed.entries.filter((e) => e.entry_date < period.start || e.entry_date > period.end) : [];
    const inPeriod = period ? parsed.entries.filter((e) => e.entry_date >= period.start && e.entry_date <= period.end) : parsed.entries;
    // 仕入先名を既存の台帳（移行した台帳 PDF の名前など）にそろえてから、重なり・集計を見る
    const { entries: aligned, renamed } = alignSupplierNames(inPeriod, existing);
    const overlap = findOverlappingEntries(existing, aligned, period);
    // 置き換えでは、消える行から 要素・並び順・元の差引残高 を引き継ぐ
    const { entries, carried } = mode === 'replace' && overlap.length > 0
        ? carryOverReplacedFields(aligned, overlap)
        : { entries: aligned, carried: 0 };
    const lostElements = mode === 'replace' ? overlap.filter((e) => e.cost_element).length - entries.filter((e) => e.cost_element).length : 0;
    const summary = summarizeImport(entries, projects);

    const run = async () => {
        setIsRunning(true);
        let inserted = 0;
        try {
            // 先に新しい行を入れ、全部入ってから重なる古い行を消す（途中で失敗しても元の行は失わない）
            for (let i = 0; i < entries.length; i += SUPPLIER_LEDGER_CHUNK_SIZE) {
                await insertSupplierLedgerEntries(entries.slice(i, i + SUPPLIER_LEDGER_CHUNK_SIZE));
                inserted = Math.min(i + SUPPLIER_LEDGER_CHUNK_SIZE, entries.length);
                setProgress(`${inserted.toLocaleString()} / ${entries.length.toLocaleString()} 件`);
            }
            if (mode === 'replace' && overlap.length > 0) {
                await deleteSupplierLedgerEntries(overlap.map((e) => e.id));
            }
            showToast(`${entries.length.toLocaleString()} 件を取り込みました`, 'success');
            onDone();
        } catch (error) {
            console.error(error);
            showToast(
                inserted > 0
                    ? `取り込みが途中で止まりました（${inserted.toLocaleString()} 件まで登録済み。古い行は消していません）: ${errorReason(error)}`
                    : `取り込みに失敗しました: ${errorReason(error)}`,
                'error'
            );
            onDone();
        } finally {
            setIsRunning(false);
        }
    };

    return (
        <Modal
            label="仕入明細表の取込"
            onClose={isRunning ? undefined : onClose}
            closeOnBackdrop={false}
            overlayClassName="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
            className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto"
        >
            <div className="flex items-center justify-between p-4 border-b border-slate-200">
                <h3 className="font-bold text-slate-800 flex items-center gap-2"><Upload size={18} className="text-emerald-600" /> 仕入明細表の取込</h3>
                <IconButton label="閉じる" onClick={onClose} disabled={isRunning}><X size={18} /></IconButton>
            </div>
            <div className="p-4 space-y-4 text-sm">
                <div className="text-slate-600">ファイル: <span className="font-bold">{file.name}</span></div>
                {!parsed.headerFound ? (
                    <p className="text-red-600 font-bold">見出し行（日付・仕入先名など）が見つかりません。元のシステムの「仕入明細表」を選んでください。</p>
                ) : (
                    <>
                        <div>
                            <div className="font-bold text-slate-700 mb-1">出力期間</div>
                            <div className="flex items-center gap-2">
                                <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={`${inputCls} max-w-[11rem]`} aria-label="出力期間の開始日" />
                                <span>〜</span>
                                <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className={`${inputCls} max-w-[11rem]`} aria-label="出力期間の終了日" />
                            </div>
                            <p className="text-xs text-slate-500 mt-1">
                                日付に年がないため、元のシステムで指定した期間から年を決めます（ファイル名の「令和N年…～令和N年…」から読みます）。
                                期間は 1 年以内にしてください。
                            </p>
                            {!periodOk && <p className="text-xs text-red-600 font-bold mt-1">期間を 1 年以内で入れてください。</p>}
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                            <div className="bg-slate-50 rounded p-2"><div className="text-xs text-slate-500">取り込む行</div><div className="font-bold">{summary.count.toLocaleString()} 件</div></div>
                            <div className="bg-slate-50 rounded p-2"><div className="text-xs text-slate-500">日付の範囲</div><div className="font-bold">{summary.minDate || '-'} 〜 {summary.maxDate || '-'}</div></div>
                            <div className="bg-slate-50 rounded p-2"><div className="text-xs text-slate-500">現場に紐付く行</div><div className="font-bold">{summary.linked.toLocaleString()} 件</div></div>
                            <div className="bg-slate-50 rounded p-2"><div className="text-xs text-slate-500">税込合計</div><div className="font-bold">{fmtYen(summary.suppliers.reduce((a, s) => a + s.incl, 0))} 円</div></div>
                        </div>

                        {(parsed.errors.length > 0 || outside.length > 0) && (
                            <div className="bg-red-50 border border-red-200 rounded p-2">
                                <div className="font-bold text-red-700 mb-1">取り込まない行: {(parsed.errors.length + outside.length).toLocaleString()} 件</div>
                                <ul className="text-xs text-red-700 max-h-28 overflow-y-auto">
                                    {parsed.errors.slice(0, 50).map((e) => <li key={`e${e.row}`}>{e.row} 行目: {e.message}</li>)}
                                    {outside.slice(0, 50).map((e) => <li key={`o${e.source_row}`}>{e.source_row} 行目: 日付 {e.entry_date} が出力期間の外です</li>)}
                                </ul>
                            </div>
                        )}

                        {renamed.length > 0 && (
                            <div className="text-xs text-slate-600">
                                仕入先名を台帳にある名前にそろえます:{' '}
                                {renamed.map((r) => `${r.from} → ${r.to}（${r.count}件）`).join('、')}
                            </div>
                        )}

                        {summary.unmatchedCodes.length > 0 && (
                            <div className="text-xs text-slate-600">
                                工事コードが現場に見つからない工事CD（紐付けなしで入ります。あとで現場に工事コードを入れると紐付きます）:{' '}
                                {summary.unmatchedCodes.slice(0, 15).map((c) => `${c.code}（${c.count}件）`).join('、')}
                                {summary.unmatchedCodes.length > 15 && ' ほか'}
                            </div>
                        )}

                        <div>
                            <div className="font-bold text-slate-700 mb-1">仕入先ごと</div>
                            <div className="max-h-40 overflow-y-auto border border-slate-200 rounded">
                                <table className="w-full text-xs">
                                    <thead className="bg-slate-100 sticky top-0"><tr><th className="px-2 py-1 text-left">仕入先</th><th className="px-2 py-1 text-right">件数</th><th className="px-2 py-1 text-right">税込合計</th></tr></thead>
                                    <tbody>
                                        {summary.suppliers.map((s) => (
                                            <tr key={s.name} className="border-t border-slate-100"><td className="px-2 py-1">{s.name}</td><td className="px-2 py-1 text-right">{s.count}</td><td className="px-2 py-1 text-right">{fmtYen(s.incl)}</td></tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        {overlap.length > 0 && (
                            <div className="bg-amber-50 border border-amber-200 rounded p-2">
                                <div className="font-bold text-amber-800 flex items-center gap-1"><AlertTriangle size={14} /> 同じ仕入先・同じ期間の「仕入」の行がすでに {overlap.length.toLocaleString()} 件あります</div>
                                <div className="mt-1 space-y-1 text-xs text-amber-900">
                                    <label className="flex items-center gap-1"><input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} /> 置き換える（すでにある「仕入」の行を消して入れ直す。支払の行は残す）</label>
                                    <label className="flex items-center gap-1"><input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} /> 足す（二重になることがあります）</label>
                                </div>
                                {mode === 'replace' && (
                                    <div className="mt-1 text-xs text-amber-900">
                                        置き換える行のうち {carried.toLocaleString()} 件は、元の行の要素・並び順・元の差引残高を引き継ぎます。
                                        {lostElements > 0 && ` 要素が入っていた ${lostElements.toLocaleString()} 件は対応する行が見つからず、要素が空になります。`}
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}
            </div>
            <div className="flex justify-end items-center gap-2 p-4 border-t border-slate-200">
                {progress && <span className="text-xs text-slate-500 mr-auto">{progress}</span>}
                <button type="button" onClick={onClose} disabled={isRunning} className="px-4 py-2 rounded border border-slate-300 text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">やめる</button>
                <button
                    type="button"
                    onClick={run}
                    disabled={isRunning || !parsed.headerFound || !periodOk || entries.length === 0}
                    className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold flex items-center gap-1"
                >
                    {isRunning && <Loader2 size={14} className="animate-spin" />}
                    {entries.length.toLocaleString()} 件を取り込む
                </button>
            </div>
        </Modal>
    );
};

const SupplierLedgerTab = () => {
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const onError = useCallback((error) => {
        console.error('仕入先台帳を読み込めませんでした:', error);
        showToast(`仕入先台帳を読み込めませんでした: ${errorReason(error)}`, 'error');
    }, [showToast]);
    const { entries, setEntries, projects, isLoading, refetch } = useSupplierLedger({ onError });

    const [supplier, setSupplier] = useState('');
    const [entryType, setEntryType] = useState('');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [projectFilter, setProjectFilter] = useState('');
    const [keyword, setKeyword] = useState('');
    const [mismatchOnly, setMismatchOnly] = useState(false);
    const [page, setPage] = useState(1);

    const [editing, setEditing] = useState(null);
    const [isSaving, setIsSaving] = useState(false);
    const [importState, setImportState] = useState(null);
    const fileInputRef = useRef(null);

    const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
    const suppliers = useMemo(() => [...new Set(entries.map((e) => e.supplier_name))].sort((a, b) => a.localeCompare(b, 'ja')), [entries]);
    // 残高は絞り込みの前の全行で出す
    const balances = useMemo(() => computeRunningBalances(entries), [entries]);
    const mismatchCount = useMemo(() => [...balances.values()].filter((b) => b.mismatch).length, [balances]);

    const filtered = useMemo(() => {
        const kw = keyword.trim().normalize('NFKC').toLowerCase();
        return entries
            .filter((e) => {
                if (supplier && e.supplier_name !== supplier) return false;
                if (entryType && e.entry_type !== entryType) return false;
                if (dateFrom && e.entry_date < dateFrom) return false;
                if (dateTo && e.entry_date > dateTo) return false;
                if (projectFilter === 'none' && e.project_id) return false;
                if (projectFilter && projectFilter !== 'none' && String(e.project_id) !== projectFilter) return false;
                if (mismatchOnly && !balances.get(e.id)?.mismatch) return false;
                if (kw) {
                    const hay = [e.item_name, e.spec, e.project_name, e.project_code, e.note, e.supplier_name]
                        .filter(Boolean).join(' ').normalize('NFKC').toLowerCase();
                    if (!hay.includes(kw)) return false;
                }
                return true;
            })
            .sort(compareLedgerOrder);
    }, [entries, supplier, entryType, dateFrom, dateTo, projectFilter, keyword, mismatchOnly, balances]);

    const totals = useMemo(() => sumLedger(filtered), [filtered]);
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const currentPage = Math.min(page, totalPages);
    const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

    const resetFilters = () => {
        setSupplier(''); setEntryType(''); setDateFrom(''); setDateTo(''); setProjectFilter(''); setKeyword(''); setMismatchOnly(false); setPage(1);
    };
    const onFilter = (setter) => (e) => { setter(e.target.value); setPage(1); };

    const handleSave = async (form) => {
        const row = formToRow(form);
        if (row.entry_type !== SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE && row.payment_amount === null && row.amount_incl_tax === null) {
            showToast('支払の行は支払金額を入れてください', 'error');
            return;
        }
        setIsSaving(true);
        try {
            if (editing.id) {
                const updated = await updateSupplierLedgerEntry(editing.id, row);
                if (updated) setEntries((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
            } else {
                // 同じ仕入先・同じ日付の行の後ろに並べる
                const sameDay = entries.filter((e) => e.supplier_name === row.supplier_name && e.entry_date === row.entry_date);
                row.sort_order = sameDay.reduce((m, e) => Math.max(m, e.sort_order || 0), 0) + 1;
                const inserted = await insertSupplierLedgerEntry(row);
                if (inserted) setEntries((prev) => [...prev, inserted]);
            }
            setEditing(null);
            showToast('保存しました', 'success');
        } catch (error) {
            console.error(error);
            showToast(`保存できませんでした: ${errorReason(error)}`, 'error');
        } finally {
            setIsSaving(false);
        }
    };

    const handleDelete = async (entry) => {
        const ok = await confirm({
            title: '行を削除',
            message: `${entry.entry_date} ${entry.supplier_name} ${entry.item_name || entry.entry_type} を削除します。元に戻せません。`,
            confirmText: '削除',
            variant: 'danger',
        });
        if (!ok) return;
        try {
            await deleteSupplierLedgerEntries([entry.id]);
            setEntries((prev) => prev.filter((e) => e.id !== entry.id));
            showToast('削除しました', 'success');
        } catch (error) {
            console.error(error);
            showToast(`削除できませんでした: ${errorReason(error)}`, 'error');
        }
    };

    const handleFileSelected = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const sizeError = importFileSizeError(file);
        if (sizeError) { showToast(sizeError, 'error'); return; }
        try {
            const rows = await readLedgerFileRows(file);
            setImportState({ file, rows });
        } catch (error) {
            console.error(error);
            showToast(`ファイルを読めませんでした: ${errorReason(error)}`, 'error');
        }
    };

    if (isLoading && entries.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center p-12 h-64 bg-white rounded-xl shadow-sm border border-slate-200">
                <Loader2 className="w-8 h-8 animate-spin text-blue-500 mb-4" />
                <p className="text-slate-500 font-bold">仕入先台帳を読み込んでいます...</p>
            </div>
        );
    }

    const th = 'px-2 py-2 font-bold whitespace-nowrap border-b border-slate-200';
    const td = 'px-2 py-1.5 whitespace-nowrap';
    const tdNum = `${td} text-right tabular-nums`;

    return (
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden flex flex-col">
            <div className="p-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center gap-2">
                <BookOpen className="text-blue-600" />
                <h2 className="text-lg font-bold text-slate-800">仕入先台帳</h2>
                <span className="text-sm text-slate-500 bg-slate-200 px-2 py-0.5 rounded-full">{filtered.length.toLocaleString()} 件</span>
                <button type="button" onClick={() => setEditing({ ...EMPTY_FORM })} className="ml-2 bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded flex items-center gap-1 text-sm font-bold shadow-sm">
                    <Plus size={16} /> 新規登録
                </button>
                <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFileSelected} className="hidden" />
                <button type="button" onClick={() => fileInputRef.current?.click()} title="元のシステムの「仕入明細表」（Excel / CSV）を取り込む" className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded flex items-center gap-1 text-sm font-bold shadow-sm">
                    <Upload size={16} /> 仕入明細表を取り込む
                </button>
                {mismatchCount > 0 && (
                    <button type="button" onClick={() => { setMismatchOnly((v) => !v); setPage(1); }} className={`ml-auto text-xs font-bold px-2 py-1 rounded flex items-center gap-1 ${mismatchOnly ? 'bg-amber-500 text-white' : 'bg-amber-100 text-amber-800'}`}>
                        <AlertTriangle size={14} /> 元の差引残高と合わない行 {mismatchCount} 件
                    </button>
                )}
            </div>

            <div className="p-3 border-b border-slate-200 flex flex-wrap items-end gap-2 text-sm">
                <select value={supplier} onChange={onFilter(setSupplier)} aria-label="仕入先で絞り込む" className={`${inputCls} max-w-[14rem]`}>
                    <option value="">すべての仕入先</option>
                    {suppliers.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <select value={entryType} onChange={onFilter(setEntryType)} aria-label="区分で絞り込む" className={`${inputCls} max-w-[8rem]`}>
                    <option value="">すべての区分</option>
                    {SUPPLIER_LEDGER_ENTRY_TYPE_LIST.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <input type="date" value={dateFrom} onChange={onFilter(setDateFrom)} aria-label="日付の開始" className={`${inputCls} max-w-[10rem]`} />
                <span className="pb-1.5">〜</span>
                <input type="date" value={dateTo} onChange={onFilter(setDateTo)} aria-label="日付の終了" className={`${inputCls} max-w-[10rem]`} />
                <select value={projectFilter} onChange={onFilter(setProjectFilter)} aria-label="現場で絞り込む" className={`${inputCls} max-w-[14rem]`}>
                    <option value="">すべての現場</option>
                    <option value="none">現場に紐付いていない行</option>
                    {projects.map((p) => <option key={p.id} value={String(p.id)}>{p.name || '（名称未設定）'}{p.project_code ? `（${p.project_code}）` : ''}</option>)}
                </select>
                <input value={keyword} onChange={onFilter(setKeyword)} placeholder="名称・工事名・メモで探す" aria-label="名称・工事名・メモで探す" className={`${inputCls} max-w-[14rem]`} />
                <IconButton label="絞り込みを解除" onClick={resetFilters}><RotateCcw size={16} /></IconButton>
            </div>

            <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 text-slate-600">
                        <tr>
                            <th className={th}>日付</th><th className={th}>区分</th><th className={th}>要素</th><th className={th}>仕入先</th>
                            <th className={th}>工事CD</th><th className={th}>工事名</th><th className={th}>名称</th><th className={th}>仕様</th>
                            <th className={`${th} text-right`}>数量</th><th className={th}>単位</th><th className={`${th} text-right`}>単価</th>
                            <th className={`${th} text-right`}>税抜金額</th><th className={`${th} text-right`}>消費税</th><th className={`${th} text-right`}>税込金額</th>
                            <th className={`${th} text-right`}>支払金額</th><th className={`${th} text-right`}>差引残高</th><th className={`${th} text-center`}>操作</th>
                        </tr>
                    </thead>
                    <tbody>
                        {pageRows.length === 0 ? (
                            <tr><td colSpan={17} className="px-4 py-8 text-center text-slate-500 font-bold">データがありません</td></tr>
                        ) : pageRows.map((e) => {
                            const bal = balances.get(e.id);
                            const project = e.project_id ? projectById.get(e.project_id) : null;
                            const isPayment = e.entry_type !== SUPPLIER_LEDGER_ENTRY_TYPE.PURCHASE;
                            return (
                                <tr key={e.id} className={`border-b border-slate-100 hover:bg-slate-50 ${isPayment ? 'bg-sky-50/40' : ''}`}>
                                    <td className={td}>{e.entry_date}</td>
                                    <td className={td}>{e.entry_type}</td>
                                    <td className={td}>{e.cost_element}</td>
                                    <td className={td}>{e.supplier_name}</td>
                                    <td className={td}>{e.project_code}</td>
                                    <td className={td} title={project ? `現場: ${project.name}` : '現場に紐付いていません'}>
                                        <span className={project ? 'text-blue-700' : ''}>{e.project_name}</span>
                                    </td>
                                    <td className={td}>{e.item_name}</td>
                                    <td className={td}>{e.spec}</td>
                                    <td className={tdNum}>{fmtNum(e.quantity)}</td>
                                    <td className={td}>{e.unit}</td>
                                    <td className={tdNum}>{fmtYen(e.unit_price)}</td>
                                    <td className={tdNum}>{fmtYen(e.amount_excl_tax)}</td>
                                    <td className={tdNum}>{fmtYen(e.tax_amount)}</td>
                                    <td className={tdNum}>{fmtYen(e.amount_incl_tax)}</td>
                                    <td className={tdNum}>{fmtYen(e.payment_amount)}</td>
                                    <td className={`${tdNum} ${bal?.mismatch ? 'text-amber-700 font-bold' : ''}`} title={bal?.mismatch ? `元データの差引残高: ${fmtYen(e.source_balance)}` : undefined}>
                                        {bal?.mismatch && <AlertTriangle size={12} className="inline mr-0.5" />}
                                        {fmtYen(bal?.balance)}
                                    </td>
                                    <td className={`${td} text-center`}>
                                        <IconButton label="編集" variant="primary" className="p-1" onClick={() => setEditing({
                                            ...Object.fromEntries(Object.keys(EMPTY_FORM).map((k) => [k, toFormValue(e[k])])), id: e.id,
                                        })}><Edit3 size={14} /></IconButton>
                                        <IconButton label="削除" variant="danger" className="p-1" onClick={() => handleDelete(e)}><Trash2 size={14} /></IconButton>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                    <tfoot className="bg-slate-50 font-bold text-slate-700">
                        <tr>
                            <td className={td} colSpan={11}>合計（絞り込んだ {filtered.length.toLocaleString()} 件）</td>
                            <td className={tdNum}>{fmtYen(totals.excl)}</td>
                            <td className={tdNum}>{fmtYen(totals.tax)}</td>
                            <td className={tdNum}>{fmtYen(totals.incl)}</td>
                            <td className={tdNum}>{fmtYen(totals.payment)}</td>
                            <td className={td} colSpan={2}></td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            {totalPages > 1 && (
                <div className="flex items-center justify-end gap-2 p-3 border-t border-slate-200 text-sm">
                    <IconButton label="前のページ" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} /></IconButton>
                    <span>{currentPage} / {totalPages}</span>
                    <IconButton label="次のページ" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} /></IconButton>
                </div>
            )}

            {editing && (
                <EntryModal initial={editing} suppliers={suppliers} onClose={() => setEditing(null)} onSave={handleSave} isSaving={isSaving} />
            )}
            {importState && (
                <ImportModal
                    file={importState.file}
                    rows={importState.rows}
                    existing={entries}
                    projects={projects}
                    onClose={() => setImportState(null)}
                    onDone={() => { setImportState(null); refetch().catch(() => {}); }}
                />
            )}
        </div>
    );
};

export default React.memo(SupplierLedgerTab);
