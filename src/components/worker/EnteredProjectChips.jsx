import React from 'react';
import { X } from 'lucide-react';

/**
 * この日に入力済みの現場。押すとその現場に切り替え、× で記録を消す。
 */
export default function EnteredProjectChips({ records, projects, selectedProjectId, disabled, onSelect, onDelete }) {
    const enteredProjects = [...new Set(records.map(r => r.project_id))]
        .map(pid => projects.find(p => p.id === Number(pid)))
        .filter(Boolean);
    if (enteredProjects.length === 0) return null;

    return (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 mb-2">
            <div className="text-[10px] font-bold text-emerald-600 mb-1">✅ この日に入力済みの現場:</div>
            <div className="flex flex-wrap gap-1.5">
                {enteredProjects.map(p => {
                    const isActive = String(p.id) === String(selectedProjectId);
                    return (
                        <span key={p.id}
                            className={`inline-flex items-center text-xs font-bold rounded-full border active:scale-95 transition ${isActive
                                    ? 'bg-blue-100 text-blue-700 border-blue-300'
                                    : 'bg-white text-slate-600 border-slate-200'
                                }`}
                        >
                            {/* 現場名 → タップで切り替え */}
                            <span
                                onClick={() => onSelect(String(p.id))}
                                className="px-2.5 py-1 cursor-pointer hover:opacity-80"
                            >
                                {p.name || '無題の現場'}
                            </span>
                            {/* 削除ボタン */}
                            <button
                                onClick={(e) => { e.stopPropagation(); onDelete(p); }}
                                disabled={disabled}
                                aria-label={`${p.name || '現場'}の入力を削除`}
                                title={`${p.name || '現場'}の入力を削除`}
                                className={`pr-2 py-1 transition ${isActive ? 'text-blue-400 hover:text-red-500' : 'text-slate-300 hover:text-red-500'}`}
                            >
                                <X size={11} />
                            </button>
                        </span>
                    );
                })}
            </div>
        </div>
    );
}
