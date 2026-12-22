import React from 'react';
import { Clock } from 'lucide-react';

const approverLabel = ({ kind, name }) => {
    if (kind === 'self') return '自分（自己承認）';
    if (kind === 'site_manager') return `${name || '未設定'}（現場管理者）`;
    if (kind === 'foreman') return `${name || '未設定'}（職長）`;
    return '未設定';
};

/**
 * 承認が必要な時間外の理由と、承認する人。
 * earlyHours は hours のうち条件外の早出。approver は resolveOvertimeApprover の結果。
 */
export default function OvertimeReasonCard({ hours, earlyHours, reason, onChange, approver }) {
    return (
        <div className="bg-white rounded-2xl shadow-sm border border-orange-200 overflow-hidden mt-2">
            <div className="bg-orange-50 px-4 py-3 border-b border-orange-100 flex items-center gap-2">
                <Clock size={16} className="text-orange-500" />
                <h3 className="font-bold text-orange-800 text-sm leading-snug">
                    承認が必要な時間外 {hours.toFixed(1)}H の理由（任意）
                </h3>
                <span className="ml-auto text-[10px] font-bold text-orange-600 shrink-0">{earlyHours > 0 ? `うち早出 ${earlyHours.toFixed(1)}H。` : ''}承認が必要（条件内の早出は不要）</span>
            </div>
            <div className="p-4">
                <textarea
                    value={reason}
                    onChange={(e) => onChange(e.target.value)}
                    rows={2}
                    placeholder="例）天候による作業遅れの挽回、緊急対応 など"
                    className="w-full bg-slate-50 border border-slate-200 p-3 rounded-lg text-sm outline-none focus:border-orange-400 resize-none"
                />
                <p className="text-xs font-bold text-slate-600 mt-1.5">
                    承認者：{approverLabel(approver)}
                </p>
                <p className="text-[11px] text-slate-400 font-medium mt-0.5">
                    {approver.kind === 'self'
                        ? '送信すると承認待ちになります。承認待ちの一覧から自分で承認してください。'
                        : '送信すると承認者へ承認申請されます。'}
                </p>
            </div>
        </div>
    );
}
