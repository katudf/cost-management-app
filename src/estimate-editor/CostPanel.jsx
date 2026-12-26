import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Calculator, ChevronDown, ChevronUp, Pencil, RefreshCw } from 'lucide-react';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/ConfirmProvider';
import { useEstimateCostData } from '../hooks/useEstimateCostData';
import { errorReason } from '../utils/errorMessage';
import { toDateStr } from '../utils/dateUtils';
import { roundNinku } from '../utils/workTimeUtils';
import CansLine from './CansLine';
import CostDialog from './CostDialog';
import CostResult from './CostResult';
import { yen, yenPer } from './costFormat';
import {
  COST_STATUS, areaOf, calcSharedRowCost, canHaveCost, findSameSystem, isCostEmpty, isCostTarget, laborBudget, refreshPrices, stepWarnings, summarizeCosts,
} from './estimateCost';

const rowLabel = (row) => [row.name, row.spec].filter(Boolean).join(' ') || '（名称なし）';
const buttonClass = 'w-full flex items-center justify-center gap-1.5 border border-slate-300 text-slate-600 hover:border-blue-400 hover:text-blue-600 hover:bg-blue-50 disabled:opacity-40 disabled:pointer-events-none px-3 py-2 rounded-lg text-sm font-medium transition';

/**
 * 右パネルの「材料原価（社内用）」（docs/specs/estimate-material-cost.md）。見積書・PDF には出さない。
 * 行は、紙面のセルを押すか、下の一覧から選ぶ。
 * props:
 *   - sheets, rows: シートと、リンクを解決した明細
 *   - selectedUid: まとめて選択している行の先頭（なければ null）
 *   - issueDate, disabled（編集ロック中・保存中）
 *   - onApply: (uid, cost) => void
 *   - onRefresh: (uids | null, optionsByProduct) => void
 */
const CostPanel = ({ sheets, rows, selectedUid = null, issueDate, disabled, onApply, onRefresh }) => {
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const onError = useCallback((error) => {
    console.error('材料原価のマスタの取得エラー:', error);
    showToast('材料原価の計算に使う単価と仕様を読み込めませんでした: ' + errorReason(error), 'error');
  }, [showToast]);
  const master = useEstimateCostData({ onError });
  const { laborRate, isLoading, failed, reload } = master;

  const [activeUid, setActiveUid] = useState(null);
  const [isListOpen, setIsListOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // 紙面で押した・カーソルを置いた行を覚える（この中だけで持ち、紙面全体を描き直さない）
  useEffect(() => {
    const pick = (e) => {
      const el = e.target instanceof Element ? e.target.closest('[data-estimate-undo-scope] :is([data-cell-uid], [data-uid])') : null;
      if (el) setActiveUid(el.getAttribute('data-cell-uid') ?? el.getAttribute('data-uid'));
    };
    document.addEventListener('focusin', pick);
    document.addEventListener('click', pick);
    return () => {
      document.removeEventListener('focusin', pick);
      document.removeEventListener('click', pick);
    };
  }, []);
  useEffect(() => { if (selectedUid) setActiveUid(selectedUid); }, [selectedUid]);
  useEffect(() => { if (disabled) setIsEditing(false); }, [disabled]);

  const row = rows.find((r) => r._uid === activeUid) ?? null;
  const isEditable = !!row && canHaveCost(row);
  // 仕様を選んだあとに製品や回数を変えていれば、そのことが分かるようにする
  const system = master.systems.find((s) => s.id === row?.cost?.coating_system_id);
  const systemLabel = !row?.cost?.coating_system_name ? `${row?.cost?.steps?.length ?? 0}工程`
    : `${row.cost.coating_system_name}${system && !findSameSystem(row.cost.steps, [system]) ? '（この行だけ変更あり）' : ''}`;
  const total = useMemo(() => summarizeCosts(sheets, rows), [sheets, rows]);
  const result = isEditable ? calcSharedRowCost(row, total) : null;
  // 入力画面でも、ほかの行と分け合ったあとの金額を出す
  const resultOf = (cost) => {
    const edited = { ...row, cost };
    return calcSharedRowCost(edited, summarizeCosts(sheets, rows.map((r) => (r._uid === row._uid ? edited : r))));
  };
  const targets = useMemo(() => rows.filter(isCostTarget), [rows]);
  const today = toDateStr(new Date());
  const warnings = isEditable ? [...new Set((row.cost?.steps ?? []).flatMap((s) => stepWarnings(s, today).map((w) => `${s.product_name}: ${w}`)))] : [];
  const oldPriceRows = useMemo(() => targets.filter((r) => (r.cost?.steps ?? []).some((s) =>
    stepWarnings(s, today).some((w) => w.startsWith('古い単価')))).length, [targets, today]);

  const refresh = async (uids) => {
    setIsRefreshing(true);
    try {
      const latest = await reload();
      if (!latest) return; // 失敗は onError が知らせる
      const preview = refreshPrices(rows, uids, latest.optionsByProduct);
      if (preview.changedSteps === 0) {
        showToast('変わる単価はありません（手で入れた単価と、同じ容量の仕入がない製品は変えません）', 'info');
        return;
      }
      // 同じ塗料を行をまたいで合わせて数えた費用を見せる（行を選んでいれば、その行の分）
      const costOf = (list) => {
        const sum = summarizeCosts(sheets, list);
        return uids ? list.filter((r) => uids.has(r._uid)).reduce((n, r) => n + calcSharedRowCost(r, sum).cost, 0) : sum.cost;
      };
      const [before, after] = [costOf(rows), costOf(preview.items)];
      const ok = await confirm({
        title: '最新の単価に更新しますか？',
        message: `${preview.changedSteps}件の単価が変わり、費用は ${yen(before)} から ${yen(after)} になります。\n手で入れた単価は変えません。`,
        confirmText: '更新する',
        variant: 'primary',
      });
      if (ok) onRefresh(uids, latest.optionsByProduct);
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <section aria-label="材料原価" className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
      <div>
        <h3 className="font-bold text-slate-700 text-sm flex items-center gap-1.5"><Calculator size={15} className="text-blue-600" aria-hidden="true" /> 材料原価</h3>
        <p className="text-[11px] text-slate-500">社内だけに見えます。見積書には出ません。</p>
      </div>

      {failed && (
        <button type="button" onClick={reload} disabled={isLoading} className={buttonClass}><RefreshCw size={14} /> 単価と仕様を読み直す</button>
      )}

      {/* 選んだ行 */}
      <div className="rounded-lg border border-slate-200 p-3 space-y-2" data-testid="cost-row">
        {!row ? <p className="text-xs text-slate-500">紙面の行を押すと、その行の原価が出ます。</p> : (
          <>
            <p className="text-xs font-bold text-slate-700 break-words">{rowLabel(row)}</p>
            {!isEditable && <p className="text-xs text-slate-500">工種・コメント・リンクの行には、原価を入れません。</p>}
            {isEditable && result.status === COST_STATUS.UNSET && <p className="text-xs text-slate-500">原価は未設定です。</p>}
            {isEditable && !isCostEmpty(row.cost) && (
              <p className="text-xs text-slate-600">
                {row.cost.is_no_cost ? '費用なし（手間だけ）' : systemLabel}
                {result.perArea > 0 && <span className="font-bold"> ／ 塗料 {yenPer(result.perArea)}/㎡</span>}
              </p>
            )}
            {isEditable && (row.cost?.steps ?? []).length > 0 && (
              <ul className="text-[11px] text-slate-500 space-y-1">
                {row.cost.steps.map((s, i) => (
                  <li key={i}>{s.product_name}（{s.usage_rate ?? '—'}{s.usage_unit}{s.usage_basis === '合計' ? '・合計' : ''}×{s.coat_count ?? '—'}回・{s.unit_price == null ? '単価なし' : `${yenPer(s.unit_price)}/${s.price_unit}`}）<CansLine step={s} area={areaOf(row)} /></li>
                ))}
              </ul>
            )}
            {result?.status === COST_STATUS.INCOMPLETE && (
              <p className="flex items-start gap-1 text-xs font-bold text-amber-700"><AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" /> 計算に足りないもの: {result.missing.join('・')}</p>
            )}
            {result?.status === COST_STATUS.OK && <CostResult result={result} laborRate={laborRate} issueDate={issueDate} />}
            {warnings.map((w) => <p key={w} className="text-[11px] text-amber-700">{w}</p>)}
            {isEditable && !disabled && (
              <button type="button" onClick={() => setIsEditing(true)} disabled={isLoading || failed} className={buttonClass}>
                <Pencil size={14} /> {isLoading ? '読み込み中…' : isCostEmpty(row.cost) ? '原価を入れる' : '原価を直す'}
              </button>
            )}
            {isEditable && !disabled && (row.cost?.steps ?? []).length > 0 && (
              <button type="button" onClick={() => refresh(new Set([row._uid]))} disabled={isLoading || isRefreshing} className={buttonClass}>
                <RefreshCw size={14} /> この行を最新の単価に
              </button>
            )}
          </>
        )}
      </div>

      {/* 見積全体 */}
      <div className="space-y-2" data-testid="cost-total">
        <p className="flex justify-between text-xs font-bold text-slate-700"><span>見積全体</span><span>{total.targetRows}行中{total.countedRows}行を集計</span></p>
        {total.countedRows > 0 && <CostResult result={total} laborRate={laborRate} issueDate={issueDate} />}
        {total.materials.length > 0 && (
          <div className="rounded-lg border border-slate-200 p-2 text-[11px]">
            <p className="font-bold text-slate-700">搬入する塗料</p>
            <ul className="mt-1 space-y-1" data-testid="cost-materials">
              {total.materials.map((m) => (
                <li key={m.key} className="flex items-start justify-between gap-2 text-slate-600">
                  <span className="min-w-0 break-words">{m.product_name}{m.size != null && ` ${m.size}${m.measure}`}</span>
                  <span className="shrink-0 text-right">
                    <strong className="text-slate-800">{m.carry == null ? `${m.value.toFixed(1)}${m.measure}` : `${m.carry}${m.counter}`}</strong> {yen(m.cost)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-slate-500">色の違いは見ていません。色を分けるときは、色ごとに缶数を足してください。</p>
          </div>
        )}
        {total.incompleteRows > 0 && <p className="text-[11px] font-bold text-amber-700">足りないものがあり、計算できない行が{total.incompleteRows}行あります。</p>}
        {total.outsideRows > 0 && <p className="text-[11px] text-slate-500">見積の合計に入っていないシートの{total.outsideRows}行は、数えていません。</p>}
        {oldPriceRows > 0 && <p className="text-[11px] text-amber-700">1年より前の仕入単価を使っている行が{oldPriceRows}行あります。</p>}
        <p className="text-[11px] text-slate-500">明細の金額だけで計算します。安全費・法定福利費と NET は含みません。</p>
        {laborRate && (
          <p className="text-[11px] text-slate-500">
            {laborRate.ninkuPrice ? `1人工 ${yenPer(laborRate.ninkuPrice)}で計算しています。`
              : laborRate.hourlyWage ? `見積の1人工あたりの単価が未設定なので、工事の人工費用（${yenPer(laborRate.hourlyWage)}/時）で計算しています。設定の「基本設定」で入れられます。` : '人工の単価が未設定です。'}
          </p>
        )}
        {!disabled && targets.some((r) => (r.cost?.steps ?? []).length > 0) && (
          <button type="button" onClick={() => refresh(null)} disabled={isLoading || isRefreshing} className={buttonClass}>
            <RefreshCw size={14} /> 全部の行を最新の単価に
          </button>
        )}
        {targets.length > 0 && (
          <button type="button" aria-expanded={isListOpen} onClick={() => setIsListOpen((v) => !v)} className="flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-800">
            {isListOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />} 行ごとの一覧
          </button>
        )}
        {isListOpen && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {targets.map((r) => {
              const c = calcSharedRowCost(r, total);
              const labor = laborBudget(c.remaining, laborRate, issueDate);
              const status = c.status === COST_STATUS.UNSET ? '未設定' : c.status === COST_STATUS.INCOMPLETE ? '計算できない'
                : c.cost > 0 && c.remaining < 0 ? '費用が超過' : labor ? `${roundNinku(labor.ninku).toFixed(1)}人工` : yen(c.remaining);
              return (
                <li key={r._uid}>
                  <button type="button" aria-pressed={r._uid === activeUid} onClick={() => setActiveUid(r._uid)}
                    className={`flex w-full items-start justify-between gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-slate-50 ${r._uid === activeUid ? 'bg-blue-50' : ''}`}>
                    <span className="min-w-0 break-words text-slate-700">{rowLabel(r)}</span>
                    <span className={`shrink-0 font-bold ${status === '費用が超過' ? 'text-red-600' : 'text-slate-600'}`}>{status}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 右パネルは sticky で重なりの順が閉じているので、中に出すと左のページ一覧の下に隠れる */}
      {isEditing && isEditable && createPortal(
        <CostDialog
          row={row}
          resultOf={resultOf}
          master={master}
          issueDate={issueDate}
          today={today}
          onClose={() => setIsEditing(false)}
          onApply={(cost) => { setIsEditing(false); onApply(row._uid, cost); }}
        />,
        document.body,
      )}
    </section>
  );
};

export default CostPanel;
