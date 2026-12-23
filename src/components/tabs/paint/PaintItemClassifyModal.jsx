import React, { useMemo, useRef, useState } from 'react';
import { ListChecks, Loader2, Save, X } from 'lucide-react';
import Modal from '../../Modal';
import IconButton from '../../IconButton';
import { useToast } from '../../Toast';
import { useDiscardConfirm } from '../../../hooks/useUnsavedGuard';
import { isFormChanged } from '../../../utils/unsavedGuard';
import { classifyPaintItem, createPaintProduct } from '../../../features/paint/supabasePaint';
import { parsePaintItemName } from '../../../utils/paintItemUtils';
import {
    PAINT_EXCLUDED_REASON_LIST, PAINT_GLOSS_LIST, PAINT_ITEM_STATUS, PAINT_PACKAGE_KIND_LIST, PAINT_SIZE_UNIT, PAINT_SIZE_UNIT_LIST,
} from '../../../utils/constants';

const NEW_PRODUCT = 'new';
const inputClass = 'w-full px-3 py-2.5 rounded-lg border-2 border-slate-200 bg-white font-bold text-slate-700 text-sm outline-none focus:border-blue-500 transition';
const labelClass = 'block text-xs font-bold text-slate-500 mb-1';

const buildForm = (item, suggestion) => {
    // 振り分け済みならその内容、未分類なら候補、候補も無ければ品名から読めた分だけを入れておく
    const isNew = item.status === PAINT_ITEM_STATUS.UNCLASSIFIED;
    const source = isNew ? (suggestion ?? parsePaintItemName(item.sample_name)) : item;
    return {
        excluded: source.status === PAINT_ITEM_STATUS.EXCLUDED,
        excludedReason: source.excluded_reason ?? '',
        productId: source.product_id ? String(source.product_id) : '',
        newName: '',
        newManufacturerId: '',
        newRoleId: '',
        kind: source.kind ?? '',
        sizeValue: source.size_value == null ? '' : String(Number(source.size_value)),
        sizeUnit: source.size_unit ?? PAINT_SIZE_UNIT.KG,
        color: source.color ?? '',
        gloss: source.gloss ?? '',
        skipPrice: item.skip_price ?? false,
    };
};

/** 仕入先台帳の品名を、塗料製品の容量か「対象外」に振り分けるダイアログ */
const PaintItemClassifyModal = ({ item, suggestion, products, masters, onClose, onSaved }) => {
    const { showToast } = useToast();
    const confirmDiscard = useDiscardConfirm();
    const [initialForm] = useState(() => buildForm(item, suggestion));
    const [form, setForm] = useState(initialForm);
    const [productSearch, setProductSearch] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    // 製品の登録だけ済んで振り分けに失敗したとき、やり直しで同じ製品を二重に作らない
    const createdProductRef = useRef(null);

    const set = (patch) => setForm((prev) => ({ ...prev, ...patch }));
    const isNewProduct = form.productId === NEW_PRODUCT;

    const productOptions = useMemo(() => {
        const term = productSearch.normalize('NFKC').replace(/\s/g, '').toLowerCase();
        return products
            .filter((p) => String(p.id) === form.productId
                || !term || `${p.name}${p.manufacturer?.name ?? ''}`.normalize('NFKC').replace(/\s/g, '').toLowerCase().includes(term))
            .sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    }, [products, productSearch, form.productId]);

    const requestClose = async () => {
        if (isSaving) return;
        if (await confirmDiscard(isFormChanged(initialForm, form))) onClose();
    };

    const validate = () => {
        if (form.excluded) return form.excludedReason.trim() ? null : '対象外の理由を入れてください';
        if (!form.productId) return '塗料製品を選んでください';
        if (isNewProduct && (!form.newName.trim() || !form.newManufacturerId || !form.newRoleId)) return '新しい製品の製品名・メーカー・工程区分を入れてください';
        if (isNewProduct && !createdProductRef.current && products.some((p) => p.name === form.newName.trim())) return '同じ名前の製品が登録済みです。一覧から選んでください';
        if (!form.kind) return '種類を選んでください';
        if (form.sizeValue !== '' && !(Number(form.sizeValue) > 0)) return '容量は 0 より大きい数字を入れてください';
        return null;
    };

    const handleSave = async () => {
        const message = validate();
        if (message) {
            showToast(message, 'error');
            return;
        }
        setIsSaving(true);
        try {
            if (form.excluded) {
                await classifyPaintItem(item, { excludedReason: form.excludedReason.trim() });
            } else {
                let productId = Number(form.productId);
                if (isNewProduct) {
                    createdProductRef.current ??= await createPaintProduct({
                        name: form.newName.trim(),
                        manufacturer_id: Number(form.newManufacturerId),
                        process_role_id: Number(form.newRoleId),
                    });
                    productId = createdProductRef.current.id;
                }
                await classifyPaintItem(item, {
                    productId,
                    kind: form.kind,
                    sizeValue: form.sizeValue === '' ? null : Number(form.sizeValue),
                    sizeUnit: form.sizeValue === '' ? null : form.sizeUnit,
                    color: form.color,
                    gloss: form.gloss,
                    skipPrice: form.skipPrice,
                });
            }
            showToast('品名を振り分けました', 'success');
            onSaved();
        } catch (error) {
            console.error('品名の振り分けエラー:', error);
            showToast('品名の振り分けに失敗しました', 'error');
            setIsSaving(false);
        }
    };

    return (
        <Modal
            label="品名の振り分け"
            onClose={requestClose}
            closeOnBackdrop={false}
            overlayClassName="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4"
            className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto"
        >
            <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-center rounded-t-xl">
                <h4 className="font-bold text-slate-800 flex items-center gap-2"><ListChecks size={18} className="text-blue-600" />品名の振り分け</h4>
                <IconButton label="閉じる" variant="ghost" onClick={requestClose}><X size={20} /></IconButton>
            </div>
            <div className="p-6 space-y-4">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                    <div className="text-[11px] font-bold text-slate-400">台帳の品名</div>
                    <div className="text-sm font-bold text-slate-800 break-all">{item.sample_name}</div>
                    {item.status === PAINT_ITEM_STATUS.UNCLASSIFIED && suggestion && (
                        <div className="text-[11px] font-bold text-slate-500 mt-1 break-all">「{suggestion.matched_name}」に似ているため、候補を入れてあります。</div>
                    )}
                </div>

                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="振り分け先">
                    {[[false, '塗料製品に結び付ける'], [true, '対象外にする']].map(([value, label]) => (
                        <label key={label} className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border-2 text-sm font-bold cursor-pointer transition ${form.excluded === value ? 'bg-blue-50 border-blue-400 text-blue-700' : 'bg-white border-slate-200 text-slate-600'}`}>
                            <input type="radio" name="paint-item-target" checked={form.excluded === value} onChange={() => set({ excluded: value })} className="accent-blue-600" />
                            {label}
                        </label>
                    ))}
                </div>

                {form.excluded ? (
                    <div>
                        <label htmlFor="paint-item-reason" className={labelClass}>対象外の理由 <span className="text-red-500">*</span></label>
                        <input id="paint-item-reason" list="paint-item-reasons" value={form.excludedReason} onChange={(e) => set({ excludedReason: e.target.value })} className={inputClass} placeholder="例: 塗料以外" />
                        <datalist id="paint-item-reasons">{PAINT_EXCLUDED_REASON_LIST.map((r) => <option key={r} value={r} />)}</datalist>
                    </div>
                ) : (
                    <>
                        <div className="space-y-2">
                            <label htmlFor="paint-item-product" className={labelClass}>塗料製品 <span className="text-red-500">*</span></label>
                            <input type="text" value={productSearch} onChange={(e) => setProductSearch(e.target.value)} className={inputClass} placeholder="製品名・メーカーで絞り込み" aria-label="塗料製品を絞り込み" />
                            <select id="paint-item-product" value={form.productId} onChange={(e) => set({ productId: e.target.value })} className={inputClass}>
                                <option value="">選択してください（{productOptions.length}件）</option>
                                <option value={NEW_PRODUCT}>＋ 新しい製品を登録する</option>
                                {productOptions.map((p) => <option key={p.id} value={p.id}>{p.name}（{p.manufacturer?.name ?? '-'}）</option>)}
                            </select>
                        </div>
                        {isNewProduct && (
                            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div className="sm:col-span-2">
                                    <label htmlFor="paint-item-new-name" className={labelClass}>新しい製品名 <span className="text-red-500">*</span></label>
                                    <input id="paint-item-new-name" type="text" value={form.newName} onChange={(e) => set({ newName: e.target.value })} className={inputClass} placeholder="色・艶・容量は入れない" />
                                </div>
                                <div>
                                    <label htmlFor="paint-item-new-maker" className={labelClass}>メーカー <span className="text-red-500">*</span></label>
                                    <select id="paint-item-new-maker" value={form.newManufacturerId} onChange={(e) => set({ newManufacturerId: e.target.value })} className={inputClass}>
                                        <option value="">選択してください</option>
                                        {masters.manufacturers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label htmlFor="paint-item-new-role" className={labelClass}>工程区分 <span className="text-red-500">*</span></label>
                                    <select id="paint-item-new-role" value={form.newRoleId} onChange={(e) => set({ newRoleId: e.target.value })} className={inputClass}>
                                        <option value="">選択してください</option>
                                        {masters.processRoles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                                    </select>
                                </div>
                                <p className="sm:col-span-2 text-[11px] font-bold text-slate-400">メーカーが無いときは「マスタ管理」で先に登録してください。タグなどは「塗料製品」で後から足せます。</p>
                            </div>
                        )}
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label htmlFor="paint-item-kind" className={labelClass}>種類 <span className="text-red-500">*</span></label>
                                <select id="paint-item-kind" value={form.kind} onChange={(e) => set({ kind: e.target.value })} className={inputClass}>
                                    <option value="">選択してください</option>
                                    {PAINT_PACKAGE_KIND_LIST.map((k) => <option key={k} value={k}>{k}</option>)}
                                </select>
                            </div>
                            <div>
                                <label htmlFor="paint-item-size" className={labelClass}>容量（不明なら空欄）</label>
                                <div className="flex gap-1">
                                    <input id="paint-item-size" type="number" min="0" step="any" value={form.sizeValue} onChange={(e) => set({ sizeValue: e.target.value })} className={inputClass} />
                                    <select value={form.sizeUnit} onChange={(e) => set({ sizeUnit: e.target.value })} className={`${inputClass} !w-20`} aria-label="容量の単位">
                                        {PAINT_SIZE_UNIT_LIST.map((u) => <option key={u} value={u}>{u}</option>)}
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label htmlFor="paint-item-color" className={labelClass}>色</label>
                                <input id="paint-item-color" type="text" value={form.color} onChange={(e) => set({ color: e.target.value })} className={inputClass} />
                            </div>
                            <div>
                                <label htmlFor="paint-item-gloss" className={labelClass}>艶</label>
                                <input id="paint-item-gloss" list="paint-item-glosses" value={form.gloss} onChange={(e) => set({ gloss: e.target.value })} className={inputClass} />
                                <datalist id="paint-item-glosses">{PAINT_GLOSS_LIST.map((g) => <option key={g} value={g} />)}</datalist>
                            </div>
                        </div>
                        <label className="flex items-center gap-2 text-sm font-bold text-slate-600 cursor-pointer">
                            <input type="checkbox" checked={form.skipPrice} onChange={(e) => set({ skipPrice: e.target.checked })} className="accent-blue-600" />
                            単価の計算に入れない（誤単価など）
                        </label>
                    </>
                )}
            </div>
            <div className="sticky bottom-0 bg-white border-t border-slate-200 px-6 py-4 flex justify-end gap-3 rounded-b-xl">
                <button type="button" onClick={requestClose} disabled={isSaving} className="px-5 py-2.5 rounded-lg font-bold text-sm text-slate-500 bg-white border border-slate-200 hover:bg-slate-100 transition disabled:opacity-50">キャンセル</button>
                <button type="button" onClick={handleSave} disabled={isSaving} className="px-5 py-2.5 rounded-lg font-bold text-sm bg-blue-600 text-white hover:bg-blue-700 transition flex items-center gap-1 disabled:opacity-50">
                    {isSaving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}保存する
                </button>
            </div>
        </Modal>
    );
};

export default PaintItemClassifyModal;
