import React from 'react';
import { ArrowUpToLine, Plus, Trash2 } from 'lucide-react';
import IconButton from '../../IconButton';
import { PAINT_USAGE_COATS_LIST, PAINT_USAGE_SOURCE_KIND_LIST, PAINT_USAGE_UNIT_LIST } from '../../../utils/constants';
import { changeUsageRate, emptyUsageRate } from '../../../utils/paintUsageUtils';

const inputClass = 'w-full px-2.5 py-2 rounded-lg border-2 border-slate-200 bg-white font-bold text-slate-700 text-sm outline-none focus:border-blue-500 transition';

const Field = ({ label, className = '', children }) => (
    <label className={`block text-xs font-bold text-slate-500 ${className}`}>
        <span className="block mb-1">{label}</span>
        {children}
    </label>
);

/** 塗料製品の登録・編集の中の、標準使用量の入力。条件ごとに 1 件で、先頭が一覧に出る代表 */
const PaintUsageRatesEditor = ({ rates, onChange }) => {
    const update = (index, patch) => onChange(rates.map((rate, i) => (i === index ? changeUsageRate(rate, patch) : rate)));
    const moveToTop = (index) => onChange([rates[index], ...rates.filter((_, i) => i !== index)]);
    const text = (rate, index, key, props) => (
        <input type="text" value={rate[key]} onChange={(e) => update(index, { [key]: e.target.value })} className={inputClass} {...props} />
    );
    const select = (rate, index, key, options, blank) => (
        <select value={rate[key]} onChange={(e) => update(index, { [key]: e.target.value })} className={inputClass}>
            {blank && <option value="">{blank}</option>}
            {options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
    );

    return (
        <section aria-label="標準使用量" className="border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between gap-2 mb-2">
                <div>
                    <div className="text-xs font-bold text-slate-500">標準使用量（1㎡あたり）</div>
                    <div className="text-[11px] font-bold text-slate-500">下地や塗り方で値が違うときは、分けて登録します。先頭の値が一覧に出ます。</div>
                </div>
                <button
                    type="button"
                    onClick={() => onChange([...rates, emptyUsageRate()])}
                    className="px-3 py-2 rounded-lg font-bold text-xs bg-white border border-slate-200 text-blue-600 hover:border-blue-300 transition flex items-center gap-1 shrink-0"
                >
                    <Plus size={14} /> 使用量を追加
                </button>
            </div>
            <div className="space-y-3">
                {rates.map((rate, index) => (
                    // 行に id が無く、並べ替えと削除しかしないので、並び順をキーにする（入力はすべて親の値で描く）
                    <div key={index} role="group" aria-label={`使用量 ${index + 1}件目`} className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                        <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-bold text-slate-600">{index + 1}件目{index === 0 && '（代表）'}</span>
                            <div className="flex">
                                {index > 0 && <IconButton label="代表にする" variant="primary" onClick={() => moveToTop(index)}><ArrowUpToLine size={16} /></IconButton>}
                                <IconButton label="この使用量を外す" variant="danger" onClick={() => onChange(rates.filter((_, i) => i !== index))}><Trash2 size={16} /></IconButton>
                            </div>
                        </div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                            <Field label="使用量">
                                <input type="number" min="0" step="any" value={rate.rate_min} onChange={(e) => update(index, { rate_min: e.target.value })} className={inputClass} />
                            </Field>
                            <Field label="上限（範囲のとき）">
                                <input type="number" min="0" step="any" value={rate.rate_max} onChange={(e) => update(index, { rate_max: e.target.value })} className={inputClass} />
                            </Field>
                            <Field label="単位">{select(rate, index, 'unit', PAINT_USAGE_UNIT_LIST)}</Field>
                            <Field label="回数">{select(rate, index, 'coats', PAINT_USAGE_COATS_LIST, '記載なし')}</Field>
                            <Field label="塗り方" className="col-span-2">{text(rate, index, 'method', { placeholder: '例: ローラー・刷毛' })}</Field>
                            <Field label="下地・条件" className="col-span-2">{text(rate, index, 'condition', { placeholder: '例: スレート屋根' })}</Field>
                            <Field label="メモ" className="col-span-2 md:col-span-4">{text(rate, index, 'note', { placeholder: '例: パウダー別途' })}</Field>
                            <Field label="出典の区分">{select(rate, index, 'source_kind', PAINT_USAGE_SOURCE_KIND_LIST, '未設定')}</Field>
                            <Field label="出典の年月">{text(rate, index, 'source_date', { placeholder: '例: 2026-04' })}</Field>
                            <Field label="出典の名前" className="col-span-2">{text(rate, index, 'source_name', { placeholder: '例: 製品カタログ' })}</Field>
                            <Field label="出典のURL" className="col-span-2 md:col-span-4">{text(rate, index, 'source_url', { inputMode: 'url', placeholder: 'https://' })}</Field>
                        </div>
                    </div>
                ))}
            </div>
        </section>
    );
};

export default PaintUsageRatesEditor;
