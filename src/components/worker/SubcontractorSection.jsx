import React from 'react';
import { Trash2 } from 'lucide-react';

/**
 * 協力業者（常用）の入力。職長だけに出す。
 * directory（下請け会社マスタ）が空のときは、会社名を手で入れる。
 */
export default function SubcontractorSection({ subcontractors, directory, onAdd, onChange, onRemove }) {
    return (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden mt-2 mb-20">
            <div className="bg-blue-50 p-4 border-b border-blue-100 flex justify-between items-center">
                <h3 className="font-bold text-blue-800 leading-snug">協力業者 (常用)</h3>
                <button onClick={onAdd} className="bg-blue-600 text-white text-xs px-3 py-1.5 rounded-lg font-bold shadow-sm hover:bg-blue-700 transition">+ 追加</button>
            </div>
            <div className="p-4 flex flex-col gap-3">
                {subcontractors.length === 0 ? (
                    <div className="text-center py-4 text-slate-400 text-sm font-bold border-2 border-dashed border-slate-100 rounded-xl">追加ボタンから業者を入力してください</div>
                ) : subcontractors.map(s => (
                    <div key={s.id} className="flex gap-2 items-center bg-slate-50 p-2 rounded-xl border border-slate-100">
                        {directory.length > 0 ? (
                            <select value={s.company_name || ''} aria-label="会社名" onChange={(e) => onChange(s.id, 'company_name', e.target.value)}
                                className="flex-1 min-w-0 bg-white border border-slate-200 p-2 rounded-lg text-sm font-bold outline-none focus:border-blue-400">
                                <option value="">会社を選択</option>
                                {/* 登録外の名前（過去に手入力した記録）は、そのまま選べるように残す */}
                                {s.company_name && !directory.some(d => d.name === s.company_name) && (
                                    <option value={s.company_name}>{s.company_name}</option>
                                )}
                                {directory.map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
                            </select>
                        ) : (
                            <input type="text" placeholder="会社名" value={s.company_name || ''} onChange={(e) => onChange(s.id, 'company_name', e.target.value)}
                                className="flex-1 min-w-0 bg-white border border-slate-200 p-2 rounded-lg text-sm font-bold outline-none focus:border-blue-400" />
                        )}
                        <div className="flex items-center gap-1 shrink-0">
                            <input type="number" min="0.1" step="0.1" value={s.worker_count || ''} onChange={(e) => onChange(s.id, 'worker_count', Number(e.target.value))}
                                className="w-16 bg-white border border-slate-200 p-2 rounded-lg text-sm text-center font-bold outline-none focus:border-blue-400" />
                            <span className="text-xs font-bold text-slate-500">人</span>
                        </div>
                        <button onClick={() => onRemove(s.id)} aria-label="協力業者を削除" title="協力業者を削除" className="w-8 h-8 flex items-center justify-center shrink-0 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 transition"><Trash2 size={16} /></button>
                    </div>
                ))}
            </div>
        </div>
    );
}
