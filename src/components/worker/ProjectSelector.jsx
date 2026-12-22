import React from 'react';
import { CopyPlus, Loader2 } from 'lucide-react';
import { COMPANY_TASK_PROJECT_NAME, LEGACY_LEAVE_PROJECT_NAMES, PROJECT_STATUS } from '../../utils/constants';
import { NINKU_SOURCE_NOTE } from '../../utils/ninkuDisplay';

/**
 * 現場の選択と、選んだ現場の「前回の作業をコピー」・消化人工。
 */
export default function ProjectSelector({ projects, selectedProjectId, disabled, onSelect, showCopy, isCopying, onCopy, ninkuLabel }) {
    return (
        <>
            <label className="block text-sm font-bold text-slate-600 mb-2">現場を選択</label>
            <select value={selectedProjectId} disabled={disabled} onChange={(e) => onSelect(e.target.value)}
                className="w-full bg-white border-2 border-blue-200 text-slate-800 p-4 rounded-xl font-bold text-lg outline-none focus:border-blue-500 shadow-sm appearance-none">
                <option value="">現場を選ぶ...</option>
                {projects.filter(p => p.name === COMPANY_TASK_PROJECT_NAME).map(p => (<option key={p.id} value={p.id}>{p.name}</option>))}
                {/* 有給は「この日の休み」欄で入れる。旧来の有給用の現場は、入力済み現場のチップから過去分を開いたときだけ出す */}
                {projects.filter(p => LEGACY_LEAVE_PROJECT_NAMES.includes(p.name) && String(p.id) === String(selectedProjectId)).map(p => (<option key={p.id} value={p.id}>{p.name}（過去の入力）</option>))}
                {projects.filter(p => p.name !== COMPANY_TASK_PROJECT_NAME && !LEGACY_LEAVE_PROJECT_NAMES.includes(p.name) && p.status === PROJECT_STATUS.IN_PROGRESS).map(p => (<option key={p.id} value={p.id}>{p.name || '無題の現場'}</option>))}
            </select>
            {showCopy && (
                <button
                    type="button"
                    onClick={onCopy}
                    disabled={isCopying || disabled}
                    className="mt-2 w-full min-h-[44px] flex items-center justify-center gap-2 bg-white border-2 border-blue-200 text-blue-700 rounded-xl text-sm font-bold hover:bg-blue-50 active:bg-blue-100 disabled:opacity-60 transition"
                >
                    {isCopying ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <CopyPlus size={18} aria-hidden="true" />}
                    この現場の前回の作業をコピー
                </button>
            )}
            {/* この現場の消化人工 / 目標人工（全員に表示） */}
            {selectedProjectId && ninkuLabel && (
                <div className="mt-2 bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex items-center justify-between shadow-sm" title={NINKU_SOURCE_NOTE}>
                    <div className="flex flex-col">
                        <span className="text-xs font-bold text-slate-500">消化人工 / 目標人工</span>
                        <span className="text-[10px] text-slate-400">配置表の今日までの配置から算出（仮）</span>
                    </div>
                    <div className="text-xl font-black text-slate-800 tabular-nums">
                        {ninkuLabel.replace('/', ' / ')}<span className="text-xs text-slate-400 font-bold ml-1">人工</span>
                    </div>
                </div>
            )}
        </>
    );
}
