import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import ForemanProgressCard from './ForemanProgressCard';

/**
 * 職長ダッシュボード（見出し・進捗の更新のお願い・数字）。
 */
export default function ForemanDashboard({ summary }) {
    return (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden mb-2">
            <div className="bg-green-600 px-4 py-3 flex gap-2 items-center text-white shadow-sm">
                <CheckCircle2 className="shrink-0 w-5 h-5" /><h3 className="font-bold text-sm">職長ダッシュボード</h3>
            </div>
            <div className="bg-green-50 px-4 py-2 border-b border-green-100 text-xs font-bold text-green-800 flex items-start gap-1">
                <span className="text-green-600 mt-0.5">※</span>
                <span>あなたは職長です。本日の作業終了後、各作業項目の<strong className="text-green-700 underline underline-offset-2 mx-1">進捗率</strong>を更新してください。</span>
            </div>
            <ForemanProgressCard summary={summary} />
        </div>
    );
}
