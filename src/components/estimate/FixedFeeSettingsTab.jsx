// 見積書管理 › 設定タブ: 法定福利費・安全費（安全衛生経費）の料率。
// ここで決めた値は、これから新しく作る見積に写される（すでにある見積の金額は変わらない）。
// 計算式は src/utils/fixedFees.js。保存は事務・管理者（RPC update_estimate_fixed_fee_defaults）。
import React, { useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import SaveStatus from '../SaveStatus';
import { useToast } from '../Toast';
import { useEstimateFixedFeeSettings } from '../../hooks/useSystemSettings';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { FIXED_FEE_MODE } from '../../utils/fixedFees';
import { errorReason } from '../../utils/errorMessage';

const inputCls = 'w-full border border-slate-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-slate-50';

const FixedFeeSettingsTab = () => {
  const { showToast } = useToast();
  const { settings, setSettings, loadFailed, isSaving, isDirty, save } = useEstimateFixedFeeSettings();
  const [savedAt, setSavedAt] = useState(null);
  useUnsavedGuard({ label: '法定福利費・安全費の設定', isDirty, isSaving });

  if (loadFailed) {
    return (
      <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">
        設定の読み込みに失敗しました。画面を再読み込みしてください。
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500 py-8 justify-center" role="status">
        <Loader2 size={16} className="animate-spin" />読み込み中…
      </div>
    );
  }

  const setField = (field, value) => setSettings(s => ({ ...s, [field]: value }));
  const setRow = (index, field, value) => setSettings(s => ({
    ...s,
    welfare_rows: s.welfare_rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)),
  }));

  const outOfRange = (v) => v === '' || Number(v) < 0 || Number(v) > 100;
  const invalid = outOfRange(settings.labor_rate) || outOfRange(settings.safety_rate)
    || settings.welfare_rows.some(r => r.name.trim() !== '' && r.mode === FIXED_FEE_MODE.AUTO && outOfRange(r.rate));

  const handleSave = async () => {
    if (invalid) {
      showToast('率は 0〜100 の数で入れてください', 'error');
      return;
    }
    try {
      await save();
      setSavedAt(new Date());
      showToast('法定福利費・安全費の設定を保存しました', 'success');
    } catch (e) {
      console.error('設定の保存に失敗しました:', e);
      showToast('設定の保存に失敗しました: ' + errorReason(e), 'error');
    }
  };

  const welfareTotalRate = settings.welfare_rows
    .filter(r => r.name.trim() !== '' && r.mode === FIXED_FEE_MODE.AUTO)
    .reduce((sum, r) => sum + (Number(r.rate) || 0), 0);

  return (
    <div className="max-w-3xl space-y-6">
      <p className="text-sm text-slate-600 leading-relaxed">
        ここで決めた料率は、<strong>これから新しく作る見積</strong>に写されます。すでにある見積の金額は変わりません
        （見積エディタの「現在の設定で計算し直す」で、個別に今の料率へそろえられます）。
      </p>

      {/* 法定福利費 */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-bold text-slate-800 mb-1">法定福利費設定</h3>
        <p className="text-xs text-slate-500 mb-4 leading-relaxed">
          自動の行の金額 ＝ 工事費 × 労務費率 × 料率（保険ごとに円未満切り捨て）。
          手動の行は、見積ごとに金額を入れます。名前が空の行は使いません。
        </p>
        <div className="grid grid-cols-[1fr_9rem_9rem] gap-x-2 gap-y-1.5 items-center">
          <div className="text-sm font-bold text-slate-700">種類名</div>
          <div className="text-sm font-bold text-slate-700">料率（%）</div>
          <div className="text-sm font-bold text-slate-700">計算方式</div>
          {settings.welfare_rows.map((row, i) => (
            <React.Fragment key={i}>
              <input type="text" value={row.name} disabled={isSaving}
                aria-label={`${i + 1}行目の種類名`}
                onChange={e => setRow(i, 'name', e.target.value)} className={inputCls} />
              <input type="number" min="0" max="100" step="0.001" value={row.rate} disabled={isSaving}
                aria-label={`${i + 1}行目の料率（％）`}
                onChange={e => setRow(i, 'rate', e.target.value)}
                className={`${inputCls} ${row.mode === FIXED_FEE_MODE.MANUAL ? 'text-slate-400' : ''}`} />
              <div className="flex items-center gap-4 text-sm" role="radiogroup" aria-label={`${i + 1}行目の計算方式`}>
                {[
                  { value: FIXED_FEE_MODE.AUTO, label: '自動' },
                  { value: FIXED_FEE_MODE.MANUAL, label: '手動' },
                ].map(opt => (
                  <label key={opt.value} className="flex items-center gap-1.5 cursor-pointer">
                    <input type="radio" name={`welfare-mode-${i}`} value={opt.value} disabled={isSaving}
                      checked={row.mode === opt.value}
                      onChange={() => setRow(i, 'mode', opt.value)}
                      className="text-blue-600 focus:ring-blue-500" />
                    <span className="text-slate-700">{opt.label}</span>
                  </label>
                ))}
              </div>
            </React.Fragment>
          ))}
        </div>
        <p className="text-xs text-slate-500 mt-2">自動の行の料率の合計: {Math.round(welfareTotalRate * 1000) / 1000}%</p>

        <div className="grid grid-cols-[10rem_8rem] gap-x-2 gap-y-2 items-center mt-5">
          <label htmlFor="ff-labor-rate" className="text-sm text-slate-700">労務費率（%）</label>
          <input id="ff-labor-rate" type="number" min="0" max="100" step="0.1" value={settings.labor_rate}
            disabled={isSaving} onChange={e => setField('labor_rate', e.target.value)} className={inputCls} />
          <label htmlFor="ff-welfare-name" className="text-sm text-slate-700">見積書に出す名称</label>
          <input id="ff-welfare-name" type="text" value={settings.welfare_name}
            disabled={isSaving} onChange={e => setField('welfare_name', e.target.value)} className={inputCls} />
        </div>
        <p className="text-xs text-slate-500 mt-1">労務費率は、工事費のうち労務費が占める割合の目安です。</p>
      </section>

      {/* 安全費 */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-bold text-slate-800 mb-1">安全費（安全衛生経費）設定</h3>
        <p className="text-xs text-slate-500 mb-4">経費率計上方式: 安全費 ＝ 工事費 × 安全費率（円未満切り捨て）</p>
        <div className="grid grid-cols-[10rem_8rem] gap-x-2 gap-y-2 items-center">
          <label htmlFor="ff-safety-rate" className="text-sm text-slate-700">安全費率（%）</label>
          <input id="ff-safety-rate" type="number" min="0" max="100" step="0.01" value={settings.safety_rate}
            disabled={isSaving} onChange={e => setField('safety_rate', e.target.value)} className={inputCls} />
          <label htmlFor="ff-safety-name" className="text-sm text-slate-700">見積書に出す名称</label>
          <input id="ff-safety-name" type="text" value={settings.safety_name}
            disabled={isSaving} onChange={e => setField('safety_name', e.target.value)} className={inputCls} />
        </div>
      </section>

      <p className="text-xs text-slate-500">
        工事費は、見積のトップシートの明細の合計です（安全費・法定福利費の行は含めません）。
        税抜合計 ＝ 工事費 ＋ 安全費 ＋ 法定福利費。
      </p>

      <div className="flex items-center justify-end gap-4">
        <SaveStatus isSaving={isSaving} isDirty={isDirty} savedAt={savedAt} />
        <button type="button" onClick={handleSave} disabled={!isDirty || isSaving}
          className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white px-5 py-2 rounded-lg font-bold transition">
          {isSaving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
          保存
        </button>
      </div>
    </div>
  );
};

export default FixedFeeSettingsTab;
