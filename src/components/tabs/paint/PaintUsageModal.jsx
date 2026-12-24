import React from 'react';
import { ExternalLink, X } from 'lucide-react';
import Modal from '../../Modal';
import IconButton from '../../IconButton';
import { PAINT_USAGE_SOURCE_KIND } from '../../../utils/constants';
import { formatUsageRate } from '../../../utils/paintUsageUtils';

// メーカーの資料に直接書かれた値ではないもの。目立たせて、確かめてから使えるようにする
const WEAK_SOURCES = [PAINT_USAGE_SOURCE_KIND.CALCULATED, PAINT_USAGE_SOURCE_KIND.SIMILAR, PAINT_USAGE_SOURCE_KIND.SECONDARY];

/** 一覧の標準使用量。代表の値を出し、押すと条件別の値を開く */
export const PaintUsageSummary = ({ product, onOpen }) => {
    const [main, ...others] = product.usageRates;
    if (!main) return '-';
    return (
        <button type="button" onClick={() => onOpen(product)} className="text-left md:text-right text-blue-700 hover:underline" title="条件別の標準使用量を見る">
            {formatUsageRate(main)}
            <span className="block text-[10px] text-slate-500">
                {main.coats || '回数の記載なし'}{others.length > 0 && ` ほか${others.length}件`}
            </span>
        </button>
    );
};

/** 塗料製品の標準使用量を条件別に見る */
const PaintUsageModal = ({ product, onClose }) => (
    <Modal
        label="標準使用量"
        onClose={onClose}
        overlayClassName="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
        className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto"
    >
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-start gap-3 rounded-t-xl">
            <div>
                <h4 className="font-bold text-slate-800">標準使用量（1㎡あたり）</h4>
                <p className="text-xs font-bold text-slate-500 mt-0.5">{product.manufacturer?.name} / {product.name}</p>
            </div>
            <IconButton label="閉じる" variant="ghost" onClick={onClose}><X size={20} /></IconButton>
        </div>
        <ul className="p-4 md:p-6 space-y-3">
            {product.usageRates.map((rate, index) => (
                <li key={rate.id} className="border border-slate-200 rounded-xl p-4 text-sm font-bold text-slate-700">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base text-slate-800">{formatUsageRate(rate)}</span>
                        <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-full text-xs">{rate.coats || '回数の記載なし'}</span>
                        {index === 0 && <span className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded-full text-xs">代表</span>}
                        {rate.source_kind && (
                            <span className={`px-2 py-0.5 rounded-full text-xs ${WEAK_SOURCES.includes(rate.source_kind) ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>
                                出典: {rate.source_kind}
                            </span>
                        )}
                    </div>
                    {(rate.method || rate.condition) && <p className="mt-2">{[rate.method, rate.condition].filter(Boolean).join(' / ')}</p>}
                    {rate.note && <p className="mt-1 text-xs text-slate-500 break-words">{rate.note}</p>}
                    {(rate.source_name || rate.source_url) && (
                        <p className="mt-2 text-xs text-slate-500 break-words">
                            {rate.source_url ? (
                                <a href={rate.source_url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                                    {rate.source_name || '出典を開く'} <ExternalLink size={12} className="inline" aria-hidden="true" />
                                </a>
                            ) : rate.source_name}
                            {rate.source_date && `（${rate.source_date}）`}
                        </p>
                    )}
                </li>
            ))}
        </ul>
        <p className="px-6 pb-6 text-xs font-bold text-slate-500">標準値です。下地の吸い込みや塗り方で増減します。</p>
    </Modal>
);

export default PaintUsageModal;
