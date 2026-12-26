import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { roundNinku } from '../utils/workTimeUtils';
import { yen } from './costFormat';
import { laborBudget, materialRate } from './estimateCost';

const Line = ({ label, value, strong = false }) => (
  <div className={`flex justify-between gap-2 ${strong ? 'font-bold text-slate-800' : 'text-slate-600'}`}>
    <dt>{label}</dt><dd className="font-mono">{value}</dd>
  </div>
);

/** 金額・費用・残りと、かけられる人工。行と見積全体で同じ見せ方にする */
const CostResult = ({ result, laborRate, issueDate }) => {
  const labor = laborBudget(result.remaining, laborRate, issueDate);
  const rate = materialRate(result);
  const isOver = result.cost > 0 && result.remaining < 0;
  return (
    <dl className="space-y-1 text-xs">
      <Line label="金額（税抜）" value={yen(result.amount)} />
      <Line label={result.paintAlone == null ? '塗料代（搬入する分）' : '塗料代（この行の分）'} value={yen(result.paint)} />
      {result.paintAlone != null && <p className="text-[11px] text-slate-500">同じ塗料をほかの行と合わせて搬入し、量で分けた額です（この行だけなら {yen(result.paintAlone)}）。</p>}
      {result.paint > result.paintUsed && <div className="text-[11px]"><Line label="うち使う量の分" value={yen(result.paintUsed)} /></div>}
      {result.paintAlone == null && result.paintSeparate > result.paint && <p className="text-[11px] text-slate-500">同じ塗料は合わせて缶数を数えるので、別々に数えた {yen(result.paintSeparate)} より少なくなっています。</p>}
      {result.material > 0 && <Line label="その他の材料" value={yen(result.material)} />}
      {result.outsource > 0 && <Line label="外注" value={yen(result.outsource)} />}
      {rate != null && <Line label="材料費率" value={`${(rate * 100).toFixed(1)}%`} />}
      <div className="border-t border-slate-200 pt-1">
        <Line label="残り" value={yen(result.remaining)} strong />
      </div>
      {isOver ? (
        <p role="alert" className="flex items-center gap-1 font-bold text-red-600"><AlertTriangle size={13} aria-hidden="true" /> 費用が金額を超えています</p>
      ) : labor && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 rounded-lg bg-blue-50 px-2 py-1.5 text-blue-900">
          <dt className="whitespace-nowrap font-bold">かけられる人工</dt>
          <dd className="ml-auto whitespace-nowrap"><span className="text-base font-bold">{roundNinku(labor.ninku).toFixed(1)}</span> 人工<span className="ml-1 text-[11px]">（{labor.hours.toFixed(1)}時間）</span></dd>
        </div>
      )}
    </dl>
  );
};

export default CostResult;
