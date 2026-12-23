import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Edit3, Loader2, Receipt, X } from 'lucide-react';
import Modal from '../../Modal';
import IconButton from '../../IconButton';
import { useToast } from '../../Toast';
import { fetchPaintProducts, fetchPaintPurchaseLines } from '../../../features/paint/supabasePaint';
import { formatPaintPackage, pricePerKg } from '../../../utils/paintItemUtils';
import { PAINT_ITEM_STATUS } from '../../../utils/constants';
import PaintItemClassifyModal from './PaintItemClassifyModal';

const yen = (value) => (value == null ? '-' : `¥${Number(value).toLocaleString()}`);
const uniqueValues = (lines, key) => [...new Set(lines.map((l) => l[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
const selectClass = 'px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 outline-none focus:border-blue-400';

const yearRange = (price) => {
    if (price.year_min_price == null) return '直近1年の仕入なし';
    if (Number(price.year_min_price) === Number(price.year_max_price)) return yen(price.year_min_price);
    return `${yen(price.year_min_price)}〜${yen(price.year_max_price)}`;
};

/** 塗料製品の仕入の実績。容量ごとの単価と、開いたときの明細 */
const PaintPurchaseHistoryModal = ({ product, packages, masters, onClose, onChanged }) => {
    const { showToast } = useToast();
    const [lines, setLines] = useState(null);
    const [products, setProducts] = useState([]); // 振り分け直しの選択肢（一覧の絞り込みに関係なく全件）
    const [openPackageId, setOpenPackageId] = useState(packages.length === 1 ? packages[0].package_id : null);
    const [color, setColor] = useState('');
    const [supplier, setSupplier] = useState('');
    const [editing, setEditing] = useState(null);

    const load = useCallback(async () => {
        try {
            const [lineRows, productRows] = await Promise.all([fetchPaintPurchaseLines(product.id), fetchPaintProducts()]);
            setLines(lineRows);
            setProducts(productRows);
        } catch (error) {
            console.error('仕入の明細取得エラー:', error);
            showToast('仕入の明細の取得に失敗しました', 'error');
            setLines([]);
        }
    }, [product.id, showToast]);
    useEffect(() => { load(); }, [load]);

    const packageLines = useMemo(() => (lines ?? []).filter((l) => l.package_id === openPackageId), [lines, openPackageId]);
    const shownLines = packageLines.filter((l) => (!color || l.color === color) && (!supplier || l.supplier_name === supplier));

    const togglePackage = (id) => {
        setOpenPackageId((prev) => (prev === id ? null : id));
        setColor('');
        setSupplier('');
    };

    const openEdit = (line, price) => setEditing({
        item_key: line.item_key,
        sample_name: [line.item_name, line.spec].filter(Boolean).join(' '),
        status: PAINT_ITEM_STATUS.LINKED,
        product_id: product.id, kind: price.kind, size_value: price.size_value, size_unit: price.size_unit,
        color: line.color, gloss: line.gloss, skip_price: line.skip_price,
    });

    return (
        <>
            <Modal
                label="仕入の実績" onClose={onClose}
                overlayClassName="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
                className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-y-auto"
            >
                <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-center rounded-t-xl">
                    <div>
                        <h4 className="font-bold text-slate-800 flex items-center gap-2"><Receipt size={18} className="text-blue-600" />仕入の実績</h4>
                        <div className="text-sm font-bold text-slate-600">{product.name}<span className="ml-2 text-xs text-slate-400">{product.manufacturer?.name}</span></div>
                    </div>
                    <IconButton label="閉じる" variant="ghost" onClick={onClose}><X size={20} /></IconButton>
                </div>
                <div className="p-4 md:p-6 space-y-2">
                    <p className="text-xs font-bold text-slate-500">単価は税抜です。返品・0円・単価なしの行は計算に入れていません。</p>
                    {packages.length === 0 && <div className="p-8 text-center text-slate-400 font-bold text-sm border border-dashed border-slate-200 rounded-xl">仕入の実績はありません。</div>}
                    {packages.map((price) => {
                        const isOpen = openPackageId === price.package_id;
                        const perKg = pricePerKg(price);
                        return (
                            <section key={price.package_id} className="border border-slate-200 rounded-xl overflow-hidden" aria-label={formatPaintPackage(price)}>
                                <button type="button" onClick={() => togglePackage(price.package_id)} aria-expanded={isOpen}
                                    className="w-full p-3 text-left hover:bg-slate-50 transition grid grid-cols-2 md:grid-cols-[1.2fr_1.4fr_1.4fr_auto] gap-2 items-center font-bold">
                                    <span className="text-sm text-slate-800 flex items-center gap-1">
                                        {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}{formatPaintPackage(price)}
                                    </span>
                                    <span className="text-sm text-slate-800">
                                        <span className="block text-[10px] text-slate-400">最新{price.latest_price_date && `（${price.latest_price_date}）`}</span>
                                        {yen(price.latest_price)}{perKg != null && <span className="ml-1 text-xs text-slate-400">（{yen(perKg)}/kg）</span>}
                                    </span>
                                    <span className="text-sm text-slate-600"><span className="block text-[10px] text-slate-400">直近1年の最安〜最高</span>{yearRange(price)}</span>
                                    <span className="text-xs text-slate-400 whitespace-nowrap text-right">{price.line_count}行</span>
                                </button>
                                {isOpen && (lines === null ? (
                                    <div className="p-6 text-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin mx-auto" /></div>
                                ) : (
                                    <div className="border-t border-slate-200 p-3 bg-slate-50 space-y-2">
                                        <div className="flex flex-wrap gap-2 items-center">
                                            <select value={color} onChange={(e) => setColor(e.target.value)} className={selectClass} aria-label="色で絞り込み">
                                                <option value="">色: すべて</option>
                                                {uniqueValues(packageLines, 'color').map((c) => <option key={c} value={c}>{c}</option>)}
                                            </select>
                                            <select value={supplier} onChange={(e) => setSupplier(e.target.value)} className={selectClass} aria-label="仕入先で絞り込み">
                                                <option value="">仕入先: すべて</option>
                                                {uniqueValues(packageLines, 'supplier_name').map((s) => <option key={s} value={s}>{s}</option>)}
                                            </select>
                                            <span className="text-xs font-bold text-slate-400">{shownLines.length}行</span>
                                        </div>
                                        <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                                            <table className="w-full text-left text-xs font-bold text-slate-600">
                                                <thead><tr className="bg-slate-100 text-slate-500 whitespace-nowrap">
                                                    <th className="p-2">日付</th><th className="p-2">仕入先</th><th className="p-2">色</th><th className="p-2">艶</th>
                                                    <th className="p-2 text-right">数量</th><th className="p-2 text-right">単価</th><th className="p-2">工事名</th><th className="p-2">台帳の品名</th><th className="p-2"><span className="sr-only">操作</span></th>
                                                </tr></thead>
                                                <tbody className="divide-y divide-slate-100">
                                                    {shownLines.map((l) => (
                                                        <tr key={l.id} className={l.is_priced ? '' : 'text-slate-400'}>
                                                            <td className="p-2 whitespace-nowrap">{l.entry_date}</td>
                                                            <td className="p-2 whitespace-nowrap">{l.supplier_name}</td>
                                                            <td className="p-2 whitespace-nowrap">{l.color || '-'}</td>
                                                            <td className="p-2 whitespace-nowrap">{l.gloss || '-'}</td>
                                                            <td className="p-2 text-right whitespace-nowrap">{l.quantity == null ? '-' : `${Number(l.quantity)}${l.unit || ''}`}</td>
                                                            <td className="p-2 text-right whitespace-nowrap">{yen(l.unit_price)}{!l.is_priced && <span className="block text-[10px]">計算外</span>}</td>
                                                            <td className="p-2 min-w-[8rem]">{l.project_name || '-'}</td>
                                                            <td className="p-2 min-w-[10rem] break-all">{[l.item_name, l.spec].filter(Boolean).join(' ')}</td>
                                                            <td className="p-1"><IconButton label="この品名の振り分けを直す" onClick={() => openEdit(l, price)}><Edit3 size={14} /></IconButton></td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                ))}
                            </section>
                        );
                    })}
                </div>
            </Modal>
            {editing && (
                <PaintItemClassifyModal
                    item={editing} products={products} masters={masters}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); load(); onChanged(); }}
                />
            )}
        </>
    );
};

export default PaintPurchaseHistoryModal;
