import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, ListChecks, Loader2, Search } from 'lucide-react';
import { useToast } from '../../Toast';
import { classifyPaintItem, fetchPaintItemSummaries, fetchPaintProducts } from '../../../features/paint/supabasePaint';
import { createPaintItemSuggester, formatPaintPackage } from '../../../utils/paintItemUtils';
import { PAINT_ITEM_STATUS } from '../../../utils/constants';
import PaintItemClassifyModal from './PaintItemClassifyModal';

const STATUS_TABS = [
    { key: PAINT_ITEM_STATUS.UNCLASSIFIED, label: '未分類' },
    { key: PAINT_ITEM_STATUS.LINKED, label: '登録済み' },
    { key: PAINT_ITEM_STATUS.EXCLUDED, label: '対象外' },
];
const MAX_ROWS = 200;

const describeTarget = (target) => {
    if (!target) return '-';
    if (target.excluded_reason) return `対象外（${target.excluded_reason}）`;
    return [target.product_name, target.kind && formatPaintPackage(target), target.color, target.gloss].filter(Boolean).join(' / ');
};

/** 仕入先台帳の品名を塗料製品へ振り分ける画面 */
const PaintItemsPanel = ({ masters }) => {
    const { showToast } = useToast();
    const [items, setItems] = useState([]);
    const [products, setProducts] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [status, setStatus] = useState(PAINT_ITEM_STATUS.UNCLASSIFIED);
    const [search, setSearch] = useState('');
    const [editing, setEditing] = useState(null);
    const [savingKey, setSavingKey] = useState(null);

    const load = useCallback(async () => {
        try {
            const [itemRows, productRows] = await Promise.all([fetchPaintItemSummaries(), fetchPaintProducts()]);
            setItems(itemRows);
            setProducts(productRows);
        } catch (error) {
            console.error('仕入の品名取得エラー:', error);
            showToast('仕入の品名の取得に失敗しました', 'error');
        } finally {
            setIsLoading(false);
        }
    }, [showToast]);

    useEffect(() => { load(); }, [load]);

    const counts = useMemo(() => items.reduce((acc, item) => ({ ...acc, [item.status]: (acc[item.status] ?? 0) + 1 }), {}), [items]);
    const suggest = useMemo(() => createPaintItemSuggester(items), [items]);

    const filtered = useMemo(() => {
        const term = search.normalize('NFKC').replace(/\s/g, '').toLowerCase();
        return items
            .filter((item) => item.status === status
                && (!term || `${item.item_key}${item.product_name ?? ''}${item.supplier_names ?? ''}`.normalize('NFKC').replace(/\s/g, '').toLowerCase().includes(term)))
            .sort((a, b) => b.last_date.localeCompare(a.last_date) || a.item_key.localeCompare(b.item_key, 'ja'));
    }, [items, status, search]);

    const rows = useMemo(() => filtered.slice(0, MAX_ROWS).map((item) => {
        const suggestion = item.status === PAINT_ITEM_STATUS.UNCLASSIFIED ? suggest(item) : null;
        return { item, suggestion, target: suggestion ?? (item.status === PAINT_ITEM_STATUS.UNCLASSIFIED ? null : item) };
    }), [filtered, suggest]);

    const handleExclude = async (item, reason) => {
        setSavingKey(item.item_key);
        try {
            await classifyPaintItem(item, { excludedReason: reason });
            showToast(`対象外（${reason}）にしました。「対象外」から直せます`, 'success');
            await load();
        } catch (error) {
            console.error('品名の振り分けエラー:', error);
            showToast('品名の振り分けに失敗しました', 'error');
        } finally {
            setSavingKey(null);
        }
    };

    const isUnclassified = status === PAINT_ITEM_STATUS.UNCLASSIFIED;

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 md:p-6">
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2 mb-1"><ListChecks size={18} className="text-blue-500" />仕入の品名</h3>
            <p className="text-xs font-bold text-slate-500 mb-4">仕入先台帳の品名を塗料製品に結び付けます。一度振り分けた品名は、次の取り込みから自動で結び付きます。</p>

            <div className="flex flex-wrap gap-2 mb-3">
                {STATUS_TABS.map(({ key, label }) => (
                    <button key={key} type="button" onClick={() => setStatus(key)} aria-pressed={status === key}
                        className={`px-4 py-2 rounded-lg text-sm font-bold border transition ${status === key ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                        {label} {counts[key] ?? 0}
                    </button>
                ))}
                <div className="relative flex-1 min-w-[200px]">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
                    <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="品名・製品名・仕入先で検索..." aria-label="品名を検索"
                        className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-bold text-slate-700 outline-none focus:border-blue-400 transition" />
                </div>
            </div>

            {isLoading ? (
                <div className="p-8 text-center text-slate-400"><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />読み込み中...</div>
            ) : rows.length === 0 ? (
                <div className="p-8 text-center text-slate-400 font-bold text-sm border border-dashed border-slate-200 rounded-xl">
                    {isUnclassified && !search ? '未分類の品名はありません。' : '品名が見つかりません。'}
                </div>
            ) : (
                <>
                    {filtered.length > MAX_ROWS && <p className="text-xs font-bold text-amber-600 mb-2">{filtered.length}件のうち{MAX_ROWS}件を表示しています。検索で絞り込んでください。</p>}
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                        {rows.map(({ item, suggestion, target }) => (
                            <li key={item.item_key} className="p-3 flex flex-col md:flex-row md:items-center gap-2 md:gap-4">
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-bold text-slate-800 break-all">{item.sample_name}</div>
                                    <div className="text-[11px] font-bold text-slate-400">
                                        {item.last_date} ・ {item.line_count}行{item.last_unit_price != null && ` ・ ¥${Number(item.last_unit_price).toLocaleString()}${item.last_unit ? `/${item.last_unit}` : ''}`} ・ {item.supplier_names}
                                    </div>
                                </div>
                                <div className="md:w-72 text-xs font-bold text-slate-600 break-all">
                                    {isUnclassified && <span className="text-slate-400">候補: </span>}
                                    {describeTarget(target)}
                                    {item.skip_price && <span className="ml-1 text-amber-600">（単価の計算に入れない）</span>}
                                </div>
                                <div className="flex gap-2 shrink-0">
                                    <button type="button" onClick={() => setEditing({ item, suggestion })} disabled={savingKey !== null}
                                        className="px-3 py-2 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 transition disabled:opacity-50">
                                        {isUnclassified ? '振り分ける' : '直す'}
                                    </button>
                                    {isUnclassified && suggestion?.excluded_reason && (
                                        <button type="button" onClick={() => handleExclude(item, suggestion.excluded_reason)} disabled={savingKey !== null}
                                            className="px-3 py-2 rounded-lg text-xs font-bold bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 transition flex items-center gap-1 disabled:opacity-50">
                                            {savingKey === item.item_key ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}対象外にする
                                        </button>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>
                </>
            )}

            {editing && (
                <PaintItemClassifyModal
                    item={editing.item} suggestion={editing.suggestion} products={products} masters={masters}
                    onClose={() => setEditing(null)}
                    onSaved={() => { setEditing(null); load(); }}
                />
            )}
        </div>
    );
};

export default PaintItemsPanel;
