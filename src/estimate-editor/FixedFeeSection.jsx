// 右の設定パネルの「法定福利費・安全費」欄。
// 料率はこの見積だけの写し（header.fixed_fee_config）を直す。設定タブの値は変えない。
// 計算式は src/utils/fixedFees.js。
import React, { useMemo } from 'react';
import { Calculator, RefreshCw } from 'lucide-react';
import { formatCurrency } from '../supabaseEstimates';
import { calcFixedFees, FIXED_FEE_MODE } from '../utils/fixedFees';

const inputCls = 'border border-slate-300 rounded px-1.5 py-1 text-xs text-right focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-slate-50';

const FixedFeeSection = ({ header, totals, onChange, disabled, onEnable, onReset, onDisable }) => {
  const config = header.fixed_fee_config;
  const baseAmount = totals?.itemTotal ?? 0;
  // 表示しない設定でも内訳は見せる（表示に戻したときの金額が分かるように）
  const fees = useMemo(() => (config ? calcFixedFees(baseAmount, config) : null), [config, baseAmount]);

  if (!config) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-4">
        <h3 className="font-bold text-slate-700 text-sm mb-2">法定福利費・安全費</h3>
        <p className="text-xs text-slate-500 mb-3 leading-relaxed">
          この見積は自動計算していません。設定タブの料率で計算し、トップシートの末尾に行を足します。
        </p>
        {!disabled && (
          <button type="button" onClick={onEnable}
            className="w-full flex items-center justify-center gap-1.5 border border-slate-300 text-slate-600 hover:border-blue-400 hover:text-blue-600 hover:bg-blue-50 px-3 py-2 rounded-lg text-sm font-medium transition">
            <Calculator size={14} />
            自動計算する
          </button>
        )}
      </div>
    );
  }

  const setField = (field, value) => onChange('fixed_fee_config', { ...config, [field]: value });
  const setRow = (index, field, value) => onChange('fixed_fee_config', {
    ...config,
    welfare_rows: config.welfare_rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)),
  });
  const show = header.show_fixed_fees !== false;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
      <h3 className="font-bold text-slate-700 text-sm">法定福利費・安全費</h3>

      <label className="flex items-center gap-2 cursor-pointer text-sm">
        <input type="checkbox" disabled={disabled} checked={show}
          onChange={e => onChange('show_fixed_fees', e.target.checked)}
          className="rounded text-blue-600 focus:ring-blue-500" />
        <span className="text-slate-700">見積書に出す</span>
      </label>

      <div className="flex justify-between text-xs text-slate-500">
        <span>工事費（明細の合計）</span>
        <span className="tabular-nums">¥{formatCurrency(baseAmount)}</span>
      </div>

      {/* 安全費 */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-slate-600 flex-1">{config.safety_name}率</span>
          <input type="number" min="0" max="100" step="0.01" disabled={disabled}
            aria-label="安全費率（％）" value={config.safety_rate}
            onChange={e => setField('safety_rate', e.target.value)} className={`${inputCls} w-16`} />
          <span className="text-slate-500">%</span>
        </div>
        <div className="flex justify-between text-xs font-bold text-slate-700">
          <span>{config.safety_name}</span>
          <span className="tabular-nums">¥{formatCurrency(fees.safety)}</span>
        </div>
      </div>

      {/* 法定福利費 */}
      <div className="space-y-1 border-t border-slate-100 pt-2">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-slate-600 flex-1">労務費率</span>
          <input type="number" min="0" max="100" step="0.1" disabled={disabled}
            aria-label="労務費率（％）" value={config.labor_rate}
            onChange={e => setField('labor_rate', e.target.value)} className={`${inputCls} w-16`} />
          <span className="text-slate-500">%</span>
        </div>
        <table className="w-full text-xs">
          <tbody>
            {fees.welfareBreakdown.map(r => (
              <tr key={r.index}>
                <td className="py-0.5 pr-1 text-slate-600 leading-tight">{r.name}</td>
                {r.mode === FIXED_FEE_MODE.MANUAL ? (
                  <td colSpan={2} className="py-0.5 text-right">
                    <span className="text-[10px] text-slate-400 mr-1">手動</span>
                    <input type="number" min="0" step="1" disabled={disabled}
                      aria-label={`${r.name}の金額（円）`}
                      value={config.welfare_rows[r.index].amount ?? ''}
                      onChange={e => setRow(r.index, 'amount', e.target.value)}
                      className={`${inputCls} w-20`} placeholder="金額" />
                  </td>
                ) : (
                  <>
                    <td className="py-0.5 text-right whitespace-nowrap">
                      <input type="number" min="0" max="100" step="0.001" disabled={disabled}
                        aria-label={`${r.name}の料率（％）`}
                        value={config.welfare_rows[r.index].rate}
                        onChange={e => setRow(r.index, 'rate', e.target.value)}
                        className={`${inputCls} w-14`} />
                      <span className="text-slate-400 ml-0.5">%</span>
                    </td>
                    <td className="py-0.5 pl-1 text-right tabular-nums text-slate-600 whitespace-nowrap">
                      {formatCurrency(r.amount)}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex justify-between text-xs font-bold text-slate-700">
          <span>{config.welfare_name}</span>
          <span className="tabular-nums">¥{formatCurrency(fees.welfare)}</span>
        </div>
      </div>

      {!disabled && (
        <div className="space-y-1.5 border-t border-slate-100 pt-2">
          <button type="button" onClick={onReset}
            title="設定タブの今の料率で計算し直します"
            className="w-full flex items-center justify-center gap-1.5 border border-slate-300 text-slate-600 hover:border-blue-400 hover:text-blue-600 hover:bg-blue-50 px-3 py-1.5 rounded-lg text-xs font-medium transition">
            <RefreshCw size={12} />
            現在の設定で計算し直す
          </button>
          <button type="button" onClick={onDisable}
            className="w-full px-3 py-1.5 rounded-lg text-xs text-slate-500 hover:text-red-600 hover:bg-red-50 transition">
            自動計算をやめる
          </button>
        </div>
      )}
    </div>
  );
};

export default FixedFeeSection;
