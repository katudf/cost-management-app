import React from 'react';
import { BellRing } from 'lucide-react';

/**
 * 本人がまだ確認していない「承認されました」のお知らせ。
 */
export default function ApprovalNoticesBanner({ notices, projects, isProxyMode, isAcknowledging, onAcknowledge }) {
    return (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 mb-4 shadow-sm" role="status">
            <div className="flex items-center gap-2 text-emerald-700 font-bold mb-2 text-sm">
                <BellRing size={18} /> 承認されました（{notices.length}件）
            </div>
            <ul className="space-y-1.5 mb-3">
                {notices.map(n => {
                    const projectName = projects.find(p => String(p.id) === String(n.project_id))?.name || '（現場名不明）';
                    const dateLabel = new Date(n.date + 'T00:00:00').toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short' });
                    const content = n.kind === 'overtime'
                        ? `残業 ${n.hours.toFixed(1)}H`
                        : `作業手当（${n.task_names.join('・') || '対象作業'}）`;
                    return (
                        <li key={`${n.kind}-${n.id}`} className="bg-white/70 rounded-lg px-2 py-1.5 text-xs text-slate-700">
                            <div className="font-bold text-emerald-800">{dateLabel}　{content}</div>
                            <div className="text-slate-500">{projectName}{n.approved_by ? `｜承認: ${n.approved_by}` : ''}</div>
                        </li>
                    );
                })}
            </ul>
            {/* 代理入力中は本人が見ていないので「確認した」を出さない */}
            {!isProxyMode && (
                <button onClick={onAcknowledge} disabled={isAcknowledging}
                    className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold py-2 rounded-lg text-xs transition shadow-sm">
                    {isAcknowledging ? '記録中…' : '確認した'}
                </button>
            )}
        </div>
    );
}
