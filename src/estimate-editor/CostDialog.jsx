import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Calculator, Plus, Save, Trash2, X } from 'lucide-react';
import Modal from '../components/Modal';
import IconButton from '../components/IconButton';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/ConfirmProvider';
import { useDiscardConfirm } from '../hooks/useUnsavedGuard';
import { createCoatingSystemWithSteps } from '../features/paint/supabasePaint';
import { formatPaintPackage } from '../utils/paintItemUtils';
import { formatUsageRate } from '../utils/paintUsageUtils';
import { errorReason } from '../utils/errorMessage';
import {
  ESTIMATE_COST_KIND, ESTIMATE_COST_KIND_LIST, ESTIMATE_COST_METHOD, ESTIMATE_COST_METHOD_LIST, PAINT_USAGE_BASIS_LIST, PAINT_USAGE_UNIT_LIST,
} from '../utils/constants';
import CansLine from './CansLine';
import CostResult from './CostResult';
import { yen, yenPer } from './costFormat';
import {
  COST_STATUS, areaOf, autoPackages, calcStep, currentPriceOption, emptyCost, findSameSystem, isAreaUnit, isCostEmpty, isOddPrice, paintMaterials,
  requiredAmount, stepFromProduct, stepWarnings, stepsFromSystem, systemStepsOf, toCostNumber, usageFromRate, withPriceOption,
} from './estimateCost';

const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-slate-100 disabled:text-slate-400';
const smallButton = 'inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-600 transition hover:border-blue-400 hover:bg-blue-50 hover:text-blue-600 disabled:pointer-events-none disabled:opacity-40';
const MANUAL = 'manual';

const Field = ({ label, className = '', children }) => (
  <label className={`block text-xs font-bold text-slate-500 ${className}`}><span className="mb-1 block">{label}</span>{children}</label>
);

/** 0 以上の数の入力欄。打っている途中の文字はここで持ち、外で値が変わったらそれを出す */
const NumberInput = ({ value, onChange, ...props }) => {
  const [text, setText] = useState('');
  const shown = toCostNumber(text) === (value ?? null) && text !== '' ? text : value == null ? '' : String(Math.round(value * 10000) / 10000);
  return (
    <input type="number" min="0" step="any" className={inputClass} value={shown} {...props}
      onChange={(e) => {
        if (e.target.value.startsWith('-')) return;
        setText(e.target.value);
        onChange(toCostNumber(e.target.value));
      }} />
  );
};

const productLabel = (p) => (p.manufacturer?.name ? `[${p.manufacturer.name}] ${p.name}` : p.name);

/** 製品を名前の一部で探して選ぶ欄。候補と同じ文字になったら決まる */
const ProductInput = ({ name, listId, productByLabel, onPick, ...props }) => {
  const [text, setText] = useState(null); // null = 編集していない
  return (
    <input type="text" list={listId} className={inputClass} placeholder="製品名の一部を入れて選ぶ" autoComplete="off" {...props}
      value={text ?? name ?? ''}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const product = productByLabel.get(e.target.value);
        if (product) { onPick(product); setText(null); } else setText(e.target.value);
      }}
      onBlur={() => setText(null)} />
  );
};

const StepEditor = ({ step, index, count, area, product, options, listId, productByLabel, today, onChange, onMove, onRemove }) => {
  const patch = (next) => onChange({ ...step, ...next });
  const rates = product?.usageRates ?? [];
  const usageOf = (rate) => usageFromRate(rate);
  const rateIndex = step.is_manual_usage ? -1 : rates.findIndex((r) => {
    const u = usageOf(r);
    return u.usage_rate === step.usage_rate && u.usage_unit === step.usage_unit && u.coats === step.coats;
  });
  const option = currentPriceOption(step, options);
  const need = requiredAmount(step, area);
  const { perArea, missing } = calcStep(step);
  const [paint] = missing.length ? [] : paintMaterials([{ step, area }]);
  const priceValue = step.is_manual_price || !step.packages?.length ? MANUAL : option?.key ?? 'saved';
  const priceLabel = (o) => `${o.packages.map((p) => `${formatPaintPackage(p)} ${yenPer(p.price)}`).join(' ＋ ')}`;

  return (
    <li className="rounded-xl border border-slate-200 bg-slate-50 p-3" aria-label={`${index + 1}工程目`}>
      <div className="flex items-end gap-2">
        <span className="pb-2 text-sm font-bold text-slate-400">{index + 1}</span>
        <Field label={`製品${step.process_role_name ? `（${step.process_role_name}）` : ''}`} className="min-w-0 flex-1">
          <ProductInput name={step.product_name} listId={listId} productByLabel={productByLabel} onPick={(p) => onChange(null, p)} />
        </Field>
        <Field label="塗り回数" className="w-20"><NumberInput value={step.coat_count} step="1" onChange={(v) => patch({ coat_count: v == null ? null : Math.round(v) })} /></Field>
        <div className="flex pb-0.5">
          <IconButton label="上へ移動" disabled={index === 0} onClick={() => onMove(-1)}><ArrowUp size={16} /></IconButton>
          <IconButton label="下へ移動" disabled={index === count - 1} onClick={() => onMove(1)}><ArrowDown size={16} /></IconButton>
          <IconButton label="工程を削除" variant="danger" onClick={onRemove}><Trash2 size={16} /></IconButton>
        </div>
      </div>

      {step.product_id != null && (
        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 pl-6">
          <div className="space-y-2">
            <Field label="使用量の資料">
              <select className={inputClass} value={rateIndex < 0 ? MANUAL : rateIndex}
                onChange={(e) => { if (e.target.value !== MANUAL) patch(usageOf(rates[Number(e.target.value)])); }}>
                <option value={MANUAL}>{rates.length ? '手で入れた値' : '資料の値なし（手で入れる）'}</option>
                {rates.map((r, i) => (
                  <option key={r.id ?? i} value={i}>{[formatUsageRate(r), r.coats ?? '回数の記載なし', r.method, r.condition].filter(Boolean).join('・')}</option>
                ))}
              </select>
            </Field>
            <div className="flex gap-2">
              <Field label="使う値" className="flex-1"><NumberInput value={step.usage_rate} onChange={(v) => patch({ usage_rate: v, is_manual_usage: true })} /></Field>
              <Field label="単位" className="w-24">
                <select className={inputClass} value={step.usage_unit} onChange={(e) => patch({ usage_unit: e.target.value, is_manual_usage: true })}>
                  {PAINT_USAGE_UNIT_LIST.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </Field>
              <Field label="値の数え方" className="w-28">
                <select className={inputClass} value={step.usage_basis ?? ''} onChange={(e) => patch({ usage_basis: e.target.value || null })}>
                  <option value="">選ぶ</option>
                  {PAINT_USAGE_BASIS_LIST.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </Field>
            </div>
          </div>
          <div className="space-y-2">
            <Field label="仕入単価（税抜）">
              <select className={inputClass} value={priceValue}
                onChange={(e) => {
                  if (e.target.value === MANUAL) patch({ packages: [], is_manual_price: true, is_auto_package: false });
                  else if (e.target.value !== 'saved') onChange(withPriceOption(step, options.find((o) => o.key === e.target.value)));
                }}>
                {options.map((o) => <option key={o.key} value={o.key}>{priceLabel(o)}</option>)}
                {priceValue === 'saved' && <option value="saved">{priceLabel(step)}（入れた時点の単価）</option>}
                <option value={MANUAL}>{options.length ? '手で入れる' : '仕入の実績なし（手で入れる）'}</option>
              </select>
            </Field>
            <div className="flex items-end gap-2">
              <Field label={`1${step.price_unit}あたり（円）`} className="flex-1">
                <NumberInput value={step.unit_price} onChange={(v) => patch({ unit_price: v, packages: [], is_manual_price: true, is_auto_package: false })} />
              </Field>
              {priceValue === MANUAL && (
                <Field label="単位" className="w-20">
                  <select className={inputClass} value={step.price_unit} onChange={(e) => patch({ price_unit: e.target.value, is_manual_price: true })}>
                    <option value="kg">kg</option><option value="L">L</option>
                  </select>
                </Field>
              )}
            </div>
            {option && (
              <p className="text-[11px] text-slate-500">
                {option.year_min == null ? '直近1年の仕入なし' : `直近1年 ${yenPer(option.year_min)}〜${yenPer(option.year_max)}/${option.price_unit}`}
                {step.packages[0]?.price_date && `（${step.packages[0].price_date}の仕入）`}
                {option.unit_price !== step.unit_price && <span className="font-bold text-amber-700"> 最新は{yenPer(option.unit_price)}/{option.price_unit}</span>}
              </p>
            )}
            {step.is_auto_package && need && options.length > 1 && (
              <p className="text-[11px] text-slate-500">必要な量に合う容量を選んでいます。面積や回数を変えると選び直します。</p>
            )}
            {option && isOddPrice(option, options) && <p className="text-[11px] font-bold text-amber-700">ほかの容量と比べて単価が合いません。仕入先台帳の単価か容量を確かめてください。</p>}
          </div>
          <p className="col-span-2 text-xs">
            <CansLine step={step} area={area} />
            {missing.length ? <span className="font-bold text-amber-700">足りないもの: {missing.join('・')}</span>
              : <span className="font-bold text-slate-700">この工程の塗料 {paint ? `${yen(paint.cost)}（${paint.carry == null ? '' : `${paint.carry}${paint.counter} × ${yenPer(paint.can_price)}、`}${yenPer(paint.cost / area)}/㎡）` : `${yenPer(perArea)}/㎡`}</span>}
            {stepWarnings(step, today).map((w) => <span key={w} className="ml-3 text-amber-700">{w}</span>)}
          </p>
        </div>
      )}
    </li>
  );
};

/**
 * 1 行の材料原価の入力。仕様を選ぶ・その場で組む・仕様として保存する。
 * resultOf(cost) は、その原価にしたときの行の計算結果（同じ塗料をほかの行と分け合ったあと）。
 * 「反映する」まで見積は変わらない。仕様を選んだあとに製品などを変えても、元の仕様は変わらない。
 */
const CostDialog = ({ row, resultOf, master, issueDate, today, onClose, onApply }) => {
  const { products, systems, productById, optionsByProduct, laborRate, reload } = master;
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const confirmDiscard = useDiscardConfirm();
  const [cost, setCost] = useState(() => row.cost ?? emptyCost());
  const [systemSearch, setSystemSearch] = useState('');
  const [systemName, setSystemName] = useState('');
  const [isSavingSystem, setIsSavingSystem] = useState(false);
  const [initial] = useState(() => JSON.stringify(row.cost ?? emptyCost()));
  const listId = 'cost-product-list';

  const productByLabel = useMemo(() => {
    const map = new Map();
    products.forEach((p) => { if (!map.has(productLabel(p))) map.set(productLabel(p), p); });
    return map;
  }, [products]);
  const term = systemSearch.trim().toLowerCase();
  const shownSystems = systems.filter((s) => !term || s.id === cost.coating_system_id
    || [s.name, s.target_use, ...(s.steps ?? []).map((x) => x.product?.name)].some((t) => (t || '').toLowerCase().includes(term)));

  // 面積・回数・使用量・製品のどれが変わっても、自動で選んだ容量を合わせ直す
  const change = (fn) => setCost((c) => {
    const next = { ...c, ...fn(c) };
    return { ...next, steps: autoPackages(next.steps, areaOf({ ...row, cost: next }), optionsByProduct) };
  });
  const update = (patch) => change(() => patch);
  const setSteps = (fn) => change((c) => ({ steps: fn(c.steps) }));
  const setOthers = (fn) => setCost((c) => ({ ...c, other_costs: fn(c.other_costs) }));
  const replaceAt = (index, value) => (list) => list.map((x, i) => (i === index ? value : x));
  const removeAt = (index) => (list) => list.filter((_, i) => i !== index);
  const moveAt = (index, dir) => (list) => {
    const next = [...list];
    [next[index], next[index + dir]] = [next[index + dir], next[index]];
    return next;
  };

  const chooseSystem = async (id) => {
    const system = systems.find((s) => s.id === id);
    if (!system) { update({ coating_system_id: null, coating_system_name: null }); return; }
    if (cost.steps.some((s) => s.product_id != null) && !(await confirm({
      title: '工程を置き換えますか？', message: `いまの工程を、仕様「${system.name}」の工程に置き換えます。`, confirmText: '置き換える', variant: 'primary',
    }))) return;
    update({ coating_system_id: system.id, coating_system_name: system.name, steps: stepsFromSystem(system, productById, optionsByProduct, area) });
  };

  const area = areaOf({ ...row, cost });
  const result = resultOf(cost);
  const hasBlankStep = cost.steps.some((s) => s.product_id == null);
  const canSaveSystem = cost.steps.length > 0 && !hasBlankStep && cost.steps.every((s) => s.process_role_id != null && productById.has(s.product_id));
  const same = canSaveSystem ? findSameSystem(cost.steps, systems) : undefined;

  const saveSystem = async () => {
    const name = systemName.trim();
    if (!name) { showToast('仕様の名前を入れてください', 'error'); return; }
    if (systems.some((s) => s.name === name)) { showToast('同じ名前の仕様があります。別の名前にしてください', 'error'); return; }
    setIsSavingSystem(true);
    try {
      const created = await createCoatingSystemWithSteps({ name, target_use: null, description: null }, systemStepsOf(cost.steps));
      update({ coating_system_id: created.id, coating_system_name: name });
      setSystemName('');
      showToast(`仕様「${name}」を保存しました`, 'success');
      await reload();
    } catch (error) {
      console.error('塗装仕様の保存エラー:', error);
      showToast('仕様を保存できませんでした: ' + errorReason(error), 'error');
    } finally {
      setIsSavingSystem(false);
    }
  };

  const requestClose = async () => {
    if (!isSavingSystem && await confirmDiscard(JSON.stringify(cost) !== initial)) onClose();
  };
  const apply = () => {
    const cleaned = { ...cost, steps: cost.steps.filter((s) => s.product_id != null) };
    onApply(isCostEmpty(cleaned) ? undefined : cleaned.is_no_cost ? { ...emptyCost(), is_no_cost: true } : cleaned);
  };

  return (
    <Modal
      label="材料原価の入力"
      onClose={requestClose}
      closeOnBackdrop={false}
      overlayClassName="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4"
      className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col"
    >
      <datalist id={listId}>{[...productByLabel].map(([label, p]) => <option key={p.id} value={label}>{p.process_role?.name}</option>)}</datalist>
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-lg font-bold text-slate-800"><Calculator size={18} className="text-blue-600" aria-hidden="true" /> 材料原価の入力</h3>
          <p className="break-words text-sm text-slate-600">{[row.name, row.spec].filter(Boolean).join(' ') || '（名称なし）'}（{row.quantity || '—'} {row.unit}）</p>
        </div>
        <IconButton label="閉じる" onClick={requestClose}><X size={20} /></IconButton>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
          <input type="checkbox" checked={cost.is_no_cost} onChange={(e) => update({ is_no_cost: e.target.checked })} className="h-4 w-4" />
          費用なし（高圧洗浄など、手間だけの行）
        </label>

        {!cost.is_no_cost && (
          <>
            <div className="grid grid-cols-3 gap-3">
              <Field label="塗る面積（㎡）">
                <NumberInput value={cost.paint_area} placeholder={isAreaUnit(row.unit) && row.quantity ? `数量と同じ（${row.quantity}）` : '面積を入れる'} onChange={(v) => update({ paint_area: v })} />
              </Field>
              <Field label="仕様を探す"><input type="search" className={inputClass} value={systemSearch} onChange={(e) => setSystemSearch(e.target.value)} placeholder="名前・用途・製品名" /></Field>
              <Field label="登録済みの仕様">
                <select className={inputClass} value={cost.coating_system_id ?? ''} onChange={(e) => chooseSystem(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">選ばない（下で組む）</option>
                  {cost.coating_system_id != null && !systems.some((s) => s.id === cost.coating_system_id) && <option value={cost.coating_system_id}>{cost.coating_system_name}（削除済み）</option>}
                  {shownSystems.map((s) => <option key={s.id} value={s.id}>{s.name}{s.target_use ? `（${s.target_use}）` : ''}</option>)}
                </select>
              </Field>
            </div>

            <section aria-label="塗料の工程" className="space-y-2">
              <h4 className="text-sm font-bold text-slate-700">塗料の工程</h4>
              <ol className="space-y-2">
                {cost.steps.map((step, i) => (
                  <StepEditor key={i} step={step} index={i} count={cost.steps.length} area={area} today={today} listId={listId} productByLabel={productByLabel}
                    product={productById.get(step.product_id)} options={optionsByProduct.get(step.product_id) ?? []}
                    onChange={(next, picked) => setSteps(replaceAt(i, picked ? stepFromProduct(picked, optionsByProduct.get(picked.id), step.coat_count ?? 1, area) : next))}
                    onMove={(dir) => setSteps(moveAt(i, dir))} onRemove={() => setSteps(removeAt(i))} />
                ))}
              </ol>
              <button type="button" className={smallButton} onClick={() => setSteps((s) => [...s, { product_id: null, product_name: '', coat_count: 1 }])}><Plus size={14} /> 工程を足す</button>
              {canSaveSystem && (
                <div className="flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-slate-300 p-3">
                  <Field label="この工程を仕様として保存（次の見積から選べます。単価は入りません）" className="min-w-[16rem] flex-1">
                    <input type="text" className={inputClass} value={systemName} onChange={(e) => setSystemName(e.target.value)} placeholder="例: 外壁シリコン 2回塗り" />
                  </Field>
                  <button type="button" className={smallButton} onClick={saveSystem} disabled={isSavingSystem}><Save size={14} /> {isSavingSystem ? '保存中…' : '仕様として保存'}</button>
                  {same && same.id !== cost.coating_system_id && (
                    <p className="w-full text-xs text-amber-700">
                      同じ製品と回数の仕様「{same.name}」が登録済みです。
                      <button type="button" className="ml-1 font-bold underline" onClick={() => update({ coating_system_id: same.id, coating_system_name: same.name })}>その仕様として扱う</button>
                    </p>
                  )}
                </div>
              )}
            </section>

            <section aria-label="その他の費用" className="space-y-2">
              <h4 className="text-sm font-bold text-slate-700">その他の費用（塗料以外の材料・外注）</h4>
              {cost.other_costs.map((c, i) => {
                const set = (patch) => setOthers(replaceAt(i, { ...c, ...patch }));
                return (
                  <div key={i} className="flex items-end gap-2">
                    <Field label="名前" className="min-w-0 flex-1"><input type="text" className={inputClass} value={c.name ?? ''} onChange={(e) => set({ name: e.target.value })} placeholder="例: 足場" /></Field>
                    <Field label="区分" className="w-24"><select className={inputClass} value={c.kind} onChange={(e) => set({ kind: e.target.value })}>{ESTIMATE_COST_KIND_LIST.map((k) => <option key={k} value={k}>{k}</option>)}</select></Field>
                    <Field label="入れ方" className="w-28"><select className={inputClass} value={c.method} onChange={(e) => set({ method: e.target.value })}>{ESTIMATE_COST_METHOD_LIST.map((m) => <option key={m} value={m}>{m}</option>)}</select></Field>
                    <Field label="金額（円・税抜）" className="w-32"><NumberInput value={c.amount} onChange={(v) => set({ amount: v })} /></Field>
                    <IconButton label="費用を削除" variant="danger" onClick={() => setOthers(removeAt(i))}><Trash2 size={16} /></IconButton>
                  </div>
                );
              })}
              <button type="button" className={smallButton} onClick={() => setOthers((list) => [...list, { name: '', kind: ESTIMATE_COST_KIND.MATERIAL, method: ESTIMATE_COST_METHOD.LUMP, amount: null }])}><Plus size={14} /> 費用を足す</button>
            </section>
          </>
        )}
      </div>

      <div className="flex items-end justify-between gap-4 border-t border-slate-200 px-5 py-4">
        <div className="w-72" data-testid="cost-dialog-result">
          {result.status === COST_STATUS.OK && <CostResult result={result} laborRate={laborRate} issueDate={issueDate} />}
          {result.status === COST_STATUS.UNSET && <p className="text-xs text-slate-500">仕様を選ぶか、工程を足してください。</p>}
          {result.status === COST_STATUS.INCOMPLETE && <p className="text-xs font-bold text-amber-700">足りないもの: {result.missing.join('・')}（このまま反映もできます）</p>}
        </div>
        <div className="flex gap-3">
          <button type="button" onClick={requestClose} disabled={isSavingSystem} className="rounded-lg border border-slate-300 px-4 py-2 font-bold text-slate-600 hover:bg-slate-50">キャンセル</button>
          <button type="button" onClick={apply} disabled={isSavingSystem} className="rounded-lg bg-blue-600 px-4 py-2 font-bold text-white hover:bg-blue-700 disabled:bg-slate-300">反映する</button>
        </div>
      </div>
    </Modal>
  );
};

export default CostDialog;
