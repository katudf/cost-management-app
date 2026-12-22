import React from 'react';

const TILE = 'bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex flex-col items-center justify-center text-center';
const LABEL = 'text-[11px] font-bold text-slate-500 mb-1';

// 色と言葉の分かれ目は、管理画面の工数差異（useDashboardStats の status）と同じ
const varianceView = (variance) => {
    if (variance < -5) return { color: 'text-red-600', text: '予定より大きく遅れ' };
    if (variance < 0) return { color: 'text-amber-600', text: '予定より少し遅れ' };
    if (variance === 0) return { color: 'text-green-600', text: '予定どおり' };
    return { color: 'text-green-600', text: '予定より進んでいます' };
};

/**
 * 職長ダッシュボードの数字。金額は出さない（docs/roadmap.md P2-3）。
 * @param {{summary: ReturnType<typeof import('../../utils/projectUtils').summarizeForemanProgress>}} props
 */
export default function ForemanProgressCard({ summary }) {
    const { overallProgress, totalActual, totalTarget, variance, remainingNinku } = summary;
    const view = variance == null ? null : varianceView(variance);
    const isOver = remainingNinku != null && remainingNinku < 0;

    return (
        <div className="p-4 bg-slate-50 grid grid-cols-2 gap-3">
            <div className={TILE}>
                <div className={LABEL}>全体進捗率</div>
                <div className="text-2xl font-black text-blue-600">{overallProgress}%</div>
            </div>
            <div className={TILE}>
                <div className={LABEL}>消化工数 / 全体目標</div>
                <div className="text-lg font-black text-slate-700">
                    {totalActual.toFixed(1)} <span className="text-xs text-slate-400 font-bold mx-0.5">/</span> {totalTarget.toFixed(1)} <span className="text-xs text-slate-400">h</span>
                </div>
            </div>
            <div className={TILE}>
                <div className={LABEL}>工数差異</div>
                {view ? (
                    <>
                        <div className={`text-2xl font-black ${view.color}`}>{variance > 0 ? '+' : ''}{variance.toFixed(1)}%</div>
                        <div className={`text-[11px] font-bold mt-0.5 ${view.color}`}>{view.text}</div>
                    </>
                ) : <div className="text-2xl font-black text-slate-400">―</div>}
            </div>
            <div className={TILE}>
                <div className={LABEL}>{isOver ? '目標を超えた人工' : '残り人工'}</div>
                {remainingNinku == null ? <div className="text-2xl font-black text-slate-400">―</div> : (
                    <div className={`text-2xl font-black ${isOver ? 'text-red-600' : 'text-slate-700'}`}>
                        {Math.abs(remainingNinku).toFixed(1)}<span className="text-xs font-bold text-slate-400 ml-1">人工</span>
                    </div>
                )}
            </div>
            <p className="col-span-2 text-[11px] text-slate-500 leading-relaxed">
                {totalTarget > 0
                    ? '送信済みの日報から計算しています。工数差異は、全体進捗率から使った工数の割合を引いた値です。協力業者の人工は含みません。'
                    : '目標工数が入っていないため、工数差異と残り人工は出せません。'}
            </p>
        </div>
    );
}
