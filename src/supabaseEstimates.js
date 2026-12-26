// src/supabaseEstimates.js
// 見積書機能のSupabase操作関数

import { supabase } from './lib/supabase';
import { ITEM_TYPE, ITEM_SENTINEL, ESTIMATE_STATUS, PROJECT_STATUS } from './utils/constants';
import { getStampSignedUrl } from './utils/stampStorage';
import { DEFAULT_HOURLY_WAGE, fetchHourlyWage } from './hooks/useSystemSettings';
import { floorYen } from './utils/yenRounding';
import { calcFixedFees, hasActiveFixedFees } from './utils/fixedFees';
import { subtotalFromTotal } from './utils/grossProfit';
import { costFromDb, toCostPayload } from './estimate-editor/estimateCost';
import { toDateStr } from './utils/dateUtils';  // ローカル日付（toISOString は UTC で朝 9 時前に前日になる）

// ============================================================
// 見積書一覧取得
// ============================================================
export const fetchEstimates = async () => {
  const { data, error } = await supabase
    .from('estimates')
    .select(`
      *,
      customer:Customers(id, name),
      staff:office_staff!staff_id(id, name)
    `)
    .is('deleted_at', null)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return data;
};

// ============================================================
// 見積書1件取得（シート・明細含む）
// ============================================================
export const fetchEstimateById = async (id) => {
  const { data, error } = await supabase
    .from('estimates')
    .select(`
      *,
      customer:Customers(id, name),
      staff:office_staff!staff_id(id, name),
      sheets:estimate_sheets(*),
      items:estimate_items(*, cost:estimate_item_costs(*))
    `)
    .eq('id', id)
    .is('deleted_at', null)
    .single();

  if (error) throw error;

  if (data) {
    if (data.approved_at && /^\d+$/.test(String(data.approved_by || '').trim())) {
      const { data: approver, error: approverError } = await supabase
        .from('office_staff').select('id, name').eq('id', data.approved_by).maybeSingle();
      if (approverError) throw approverError;
      data.approver = approver;
    }
    data.sheets = (data.sheets || []).sort((a, b) => a.sort_order - b.sort_order);

    // シート未生成の見積（旧エディタ・Excel取込が作成した新規分）は
    // 仮のトップシートを補う。id:null のシートは保存時にRPCが新規発行する
    if (data.sheets.length === 0) {
      data.sheets = [{ id: null, estimate_id: data.id, sort_order: 1, title: null }];
    }

    // sheet_id が NULL の明細（移行期に旧経路で書かれた行）はトップシートへ帰属
    const topSheetId = data.sheets[0].id;
    data.items = (data.items || [])
      .sort((a, b) => a.sort_order - b.sort_order)
      // cost は社内用の材料原価（estimateCost.js）。無い行は undefined
      .map((item) => ({ ...item, cost: costFromDb(item.cost), sheet_id: item.sheet_id ?? topSheetId }));
  }
  return data;
};

// ============================================================
// 見積番号の次番号を取得（自動採番）
// ============================================================
export const getNextEstimateSeq = async (datePrefix) => {
  const { data, error } = await supabase
    .rpc('get_next_estimate_seq', { date_prefix: datePrefix });

  if (error) throw error;
  return data; // 例: '0004'
};

// ============================================================
// 見積書の新規作成
// ============================================================
export const createEstimate = async (estimateData) => {
  const { data, error } = await supabase
    .from('estimates')
    .insert([estimateData])
    .select()
    .single();

  if (error) throw error;
  return data;
};

// ============================================================
// 見積書の更新
// ============================================================
export const updateEstimate = async (id, estimateData) => {
  const { data, error } = await supabase
    .from('estimates')
    .update(estimateData)
    .eq('id', id)
    .select()
    .single();

  if (error) throw error;
  return data;
};

// ============================================================
// 見積の承認・差し戻し（SECURITY DEFINER RPC経由）
// status の pending → approved/returned 遷移と承認証跡（approved_by/approved_at）は
// DBトリガーで直接UPDATEが拒否されるため、必ずこのRPCを使うこと
// ============================================================
// 証跡カラムはDB側（now()）で記録されるため、実行後に再取得して返す。
// クライアント時刻をローカルstateに持つとDB値とズレ、後続UPDATEがトリガーに拒否されるため
const fetchApprovalTrail = async (id) => {
  const { data, error } = await supabase
    .from('estimates')
    .select('status, approved_by, approved_at, returned_reason')
    .eq('id', id)
    .single();
  if (error) throw error;
  return data;
};

export const approveEstimate = async (id) => {
  const { error } = await supabase.rpc('approve_estimate', { p_estimate_id: id });
  if (error) throw error;
  return fetchApprovalTrail(id);
};

export const returnEstimate = async (id, reason) => {
  const { error } = await supabase.rpc('return_estimate', {
    p_estimate_id: id,
    p_reason: reason,
  });
  if (error) throw error;
  return fetchApprovalTrail(id);
};

// ============================================================
// 見積書の論理削除
// ============================================================
export const deleteEstimate = async (id) => {
  const { error } = await supabase
    .from('estimates')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id);

  if (error) throw error;
};

// ============================================================
// 削除済み見積書の一覧取得（ゴミ箱・30日以内のみ）
// ============================================================
export const ESTIMATE_TRASH_RETENTION_DAYS = 30;

export const fetchDeletedEstimates = async () => {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - ESTIMATE_TRASH_RETENTION_DAYS);

  const { data, error } = await supabase
    .from('estimates')
    .select(`
      *,
      customer:Customers(id, name),
      staff:office_staff!staff_id(id, name)
    `)
    .not('deleted_at', 'is', null)
    .gte('deleted_at', cutoff.toISOString())
    .order('deleted_at', { ascending: false });

  if (error) throw error;
  return data;
};

// ============================================================
// 見積書の復元（削除から30日以内のみ・DB側RPCで期限を再検証）
// ============================================================
export const restoreEstimate = async (id) => {
  const { error } = await supabase.rpc('restore_estimate', { p_estimate_id: id });
  if (error) throw error;
};

// ============================================================
// 見積番号の重複チェック
// ============================================================
export const checkDuplicateNumber = async (estimateNumber, excludeId = null) => {
  // DBのユニーク制約は論理削除済みレコードにも適用されるため、
  // deleted_atフィルターなしで全レコードを対象にチェックする
  let query = supabase
    .from('estimates')
    .select('id')
    .eq('estimate_number', estimateNumber);

  if (excludeId) {
    query = query.neq('id', excludeId);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data && data.length > 0;
};

// ============================================================
// 空き枝番の探索（重複しない見積番号を見つける）
// ------------------------------------------------------------
// prefix（発行日8桁）・seq（連番4桁）が同じ枝番のうち、
// startBranch から始めて未使用の枝番を持つ見積番号を返す。
// ============================================================
export const findAvailableBranchNumber = async (prefix, seq, startBranch = 1) => {
  let branch = startBranch;
  let estimateNumber = `${prefix}-${seq}-${String(branch).padStart(3, '0')}`;
  while (await checkDuplicateNumber(estimateNumber)) {
    branch++;
    if (branch > 999) throw new Error('見積番号の採番に失敗しました（枝番上限）');
    estimateNumber = `${prefix}-${seq}-${String(branch).padStart(3, '0')}`;
  }
  return estimateNumber;
};

// ============================================================
// 見積書の複製（枝番+1、重複時は空き枝番まで繰り上げ）
// ============================================================
export const duplicateEstimate = async (id) => {
  // 元データ取得
  const original = await fetchEstimateById(id);

  // 枝番+1から開始し、重複があれば空きが見つかるまで繰り上げる
  const parts = original.estimate_number.split('-');
  const newNumber = await findAvailableBranchNumber(parts[0], parts[1], parseInt(parts[2]) + 1);

  // ヘッダー複製
  // customer/staff/items/sheets/creator はjoinで付与された関連テーブルのネストオブジェクトのため、
  // estimatesテーブルに存在しないカラムとしてINSERTされないよう分割代入で除外する
  const {
    id: _id,
    created_at,
    updated_at,
    deleted_at,
    customer,
    staff,
    items,
    sheets,
    creator,
    ...headerData
  } = original;
  const newEstimate = await createEstimate({
    ...headerData,
    estimate_number: newNumber,
    status: ESTIMATE_STATUS.DRAFT,
    approved_by: null,
    approved_at: null,
    returned_reason: '',
    lost_reason: '',
    issue_date: toDateStr(new Date()),
  });

  // シート＋明細複製
  // buildSaveItemsPayload で元見積のID参照をインデックス参照に変換し、
  // シートIDを全てnull（新規発行）にしてv2 RPCへ渡す。これにより
  // sheet_id / linked_sheet_id / linked_category_item_id の3列が
  // 複製先の新IDへ自動的に再マップされる（元見積のIDは一切持ち込まない）
  if (original.items?.length > 0) {
    const { payloadSheets, payloadItems } = buildSaveItemsPayload(
      original.sheets,
      original.items
    );
    const newSheets = payloadSheets.map((sheet) => ({ ...sheet, id: null }));
    await saveEstimateItemsV2(newEstimate.id, newSheets, payloadItems);
  }

  return newEstimate;
};

// ============================================================
// シート＋明細の一括保存 v2（WYSIWYGエディタ用）
// ------------------------------------------------------------
// save_estimate_items_v2 RPC は行IDが保存ごとに振り直される問題への対策として、
// リンク（linked_sheet_id / linked_category_item_id）を配列インデックスで受け取り、
// INSERT後に新IDへ再マップする。シートはUPSERTされIDが安定する。
// 引数は buildSaveItemsPayload() で組み立てたペイロードを渡すこと。
// 戻り値: 確定したシートIDの配列（payloadSheets と同順）
// ============================================================
export const saveEstimateItemsV2 = async (estimateId, payloadSheets, payloadItems) => {
  const { data, error } = await supabase.rpc('save_estimate_items_v2', {
    p_estimate_id: estimateId,
    p_sheets: payloadSheets,
    p_items: payloadItems,
  });

  if (error) throw error;
  return data?.sheet_ids || [];
};

// 表紙・シート・明細と任意の申請を一つのトランザクションで確定する。
/**
 * 品名の入力補完: 過去の見積明細から、品名に query を含むものを「品名＋仕様＋単位」ごとに
 * 最新の単価・使用回数・最終使用日つきで返す（DB関数 search_estimate_item_suggestions）。
 * @returns [{ name, spec, unit, unit_price, use_count, last_used }]
 */
export const searchEstimateItemSuggestions = async (query, limit = 10) => {
  const q = (query || '').trim();
  if (q.length < 2) return [];
  const { data, error } = await supabase.rpc('search_estimate_item_suggestions', { p_query: q, p_limit: limit });
  if (error) throw error;
  return data || [];
};

/**
 * 見積の表紙・シート・明細を 1 トランザクションで保存する。
 * @param expectedUpdatedAt 画面が読み込んだ（または前回保存した）ときの updated_at。
 *   渡すと、その後にほかの画面で保存されていた場合は DB が PT409 で保存を止める（後勝ちの上書きを防ぐ）。
 */
export const saveEstimateV3 = async (estimateId, header, sheets, items, approverStaffId = null, expectedUpdatedAt = null) => {
  const { data, error } = await supabase.rpc('save_estimate_v3', {
    p_estimate_id: estimateId || null,
    p_header: header,
    p_sheets: sheets,
    p_items: items,
    p_submit: approverStaffId != null,
    p_approver_staff_id: approverStaffId,
    ...(estimateId && expectedUpdatedAt ? { p_expected_updated_at: expectedUpdatedAt } : {}),
  });
  if (error) throw error;
  return data;
};

// ============================================================
// v2保存ペイロードの組み立て（純粋関数）
// ------------------------------------------------------------
// エディタ状態（ID参照ベース）をRPCのインデックス参照形式へ変換する。
// - sheets: 表示順の配列。id は保存済みならuuid、新規シートはnullまたは一時キー
//   （uuid形式でないidはRPCに渡さず新規扱いにする）
// - items: 全シート通しの保存順の配列。sheet_id / linked_sheet_id は sheets の
//   要素の id と、linked_category_item_id は items の要素の id と突き合わせる
//   （新規行は一時キー同士で対応が取れていればよい）
// - sheet_id が null の行はトップシート（sheets[0]）へ帰属
// - リンク先が payload 内に見つからない場合はリンクを外して保存する（削除済み参照）
// ============================================================
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const buildSaveItemsPayload = (sheets, items) => {
  const sheetIndexById = new Map();
  const payloadSheets = sheets.map((sheet, idx) => {
    if (sheet.id != null) sheetIndexById.set(sheet.id, idx);
    return {
      id: UUID_RE.test(String(sheet.id ?? '')) ? sheet.id : null,
      title: sheet.title ?? null,
    };
  });

  // ②カテゴリ合計リンクの参照解決表。保存済み行は id、未保存のクライアント行は
  // _uid / _tempId でも引けるようにする（総括表自動生成で作った未保存カテゴリへの
  // リンクを初回保存時に配列インデックスへ確定できるようにするため）。
  const itemIndexById = new Map();
  items.forEach((item, idx) => {
    if (item.id != null) itemIndexById.set(String(item.id), idx);
    if (item._uid != null) itemIndexById.set(String(item._uid), idx);
    if (item._tempId != null) itemIndexById.set(String(item._tempId), idx);
  });

  const toNumberOrNull = (v) => (v === '' || v == null ? null : Number(v));

  const payloadItems = items.map((item) => {
    const sheetIndex = item.sheet_id == null ? 0 : sheetIndexById.get(item.sheet_id);
    if (sheetIndex === undefined) {
      throw new Error('明細の所属シートが見つかりません');
    }
    const linkedSheetIndex =
      item.linked_sheet_id != null ? sheetIndexById.get(item.linked_sheet_id) : null;
    const linkedItemIndex =
      item.linked_category_item_id != null
        ? itemIndexById.get(String(item.linked_category_item_id))
        : null;

    return {
      sheet_index: sheetIndex,
      linked_sheet_index: linkedSheetIndex ?? null,
      linked_item_index: linkedItemIndex ?? null,
      item_type: item.item_type,
      category_symbol: item.category_symbol ?? null,
      name: item.name ?? '',
      spec: item.spec ?? null,
      quantity: toNumberOrNull(item.quantity),
      unit: item.unit ?? null,
      unit_price: toNumberOrNull(item.unit_price),
      amount: toNumberOrNull(item.amount),
      note: item.note ?? null,
      // 材料原価。キーが無いと、DB は原価を知らない古い画面からの保存とみなす
      cost: toCostPayload(item),
    };
  });

  return { payloadSheets, payloadItems };
};

// ============================================================
// 承認済み見積を工事案件（Projects）へ連携
// ------------------------------------------------------------
// 指定IDのProjectsが現存するかを確認する。
// 通常保存時、他画面での工事削除により estimates.project_id が孤立参照
// （FK違反）になっていないかを事前チェックするために使う。
// ============================================================
export const projectExists = async (projectId) => {
  if (!projectId) return false;
  const { data, error } = await supabase
    .from('Projects')
    .select('id')
    .eq('id', projectId)
    .limit(1);
  if (error) throw error;
  return !!(data && data.length > 0);
};

// ============================================================
// estimates.project_id で紐付け済みの案件があればそれを使い回す
// （工事名変更後の再承認でも重複作成されない）。
// 未連携の場合のみ status=見積 の案件を order 末尾に新規作成する。
// 失敗時は例外を投げる（呼び出し側で showToast 通知する想定）。
// 戻り値: 連携先となった Projects.id
// ============================================================
export const syncEstimateToProject = async ({ projectId, title, customerId, status = PROJECT_STATUS.ESTIMATE }) => {
  if (projectId) {
    const { data: existing, error: selectError } = await supabase
      .from('Projects')
      .select('id')
      .eq('id', projectId)
      .limit(1);

    if (selectError) throw selectError;
    // 既に連携済み → 作成不要（status は新規作成時のみ反映。既存案件のステータスは更新しない）
    if (existing && existing.length > 0) return projectId;
  }

  // order は「最大値 + 1」で採番する。同時に別の画面が現場を作ると一意制約（Projects_order_key）に
  // かかるため、その場合だけ採番し直して再試行する（見積番号の採番と同じ方式）。
  let lastError = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: maxOrder, error: orderError } = await supabase
      .from('Projects')
      .select('order')
      .order('order', { ascending: false })
      .limit(1);

    if (orderError) throw orderError;
    const nextOrder = (maxOrder?.[0]?.order || 0) + 1;

    const { data: inserted, error: insertError } = await supabase
      .from('Projects')
      .insert([{
        name: title,
        customerId,
        status,
        order: nextOrder,
      }])
      .select('id')
      .single();

    if (!insertError) return inserted.id;
    const isOrderConflict = insertError.code === '23505' && String(insertError.message || '').includes('order');
    if (!isOrderConflict) throw insertError;
    lastError = insertError;
  }
  throw lastError;
};

// ============================================================
// 見積の明細行（item_type: 'item'）を工事の作業項目（ProjectTasks）へコピーする
// 既に作業項目が1件以上存在する工事には反映しない（手動編集済みの上書き防止）。
// ============================================================
export const copyEstimateItemsToProjectTasks = async (projectId, estimateItems) => {
  const { data: existingTasks, error: existingError } = await supabase
    .from('ProjectTasks')
    .select('id')
    .eq('projectId', projectId)
    .limit(1);

  if (existingError) throw existingError;
  if (existingTasks && existingTasks.length > 0) return; // 既に作業項目あり → 上書きしない

  const workItems = (estimateItems || []).filter(
    (it) =>
      it.item_type === ITEM_TYPE.ITEM &&
      it.category_symbol !== ITEM_SENTINEL.COMMENT &&
      (it.name || '').trim() !== ''
  );
  if (workItems.length === 0) return;

  // 目標時間は見積金額を人工単価（cost_settings.hourly_wage）で割って算出する
  // （MasterTab.jsx の手動設定と同じ計算式: Math.round(見積金額 / 人工単価)）
  const savedWage = await fetchHourlyWage().catch((e) => {
    console.error('人工単価の取得エラー:', e);
    return null;
  });
  const hourlyWage = savedWage || DEFAULT_HOURLY_WAGE;

  const rows = workItems.map((it, idx) => {
    const amount = Number(it.amount) || 0;
    return {
      projectId,
      name: it.name,
      target_hours: hourlyWage > 0 ? Math.round(amount / hourlyWage) : 0,
      estimated_amount: amount,
      order: idx + 1,
      progress_percentage: 0,
    };
  });

  const { error: insertError } = await supabase.from('ProjectTasks').insert(rows);
  if (insertError) throw insertError;
};

// ============================================================
// 現場に紐付いた「受注」の見積と、その税抜合計（契約金額の入力に使う）
// ============================================================
export const fetchOrderedEstimateSubtotals = async (projectId) => {
  const { data, error } = await supabase
    .from('estimates')
    .select('id, title, total_with_tax, tax_rate')
    .eq('project_id', projectId)
    .eq('status', ESTIMATE_STATUS.ORDERED)
    .is('deleted_at', null)
    .order('id', { ascending: true });
  if (error) throw error;
  return (data || [])
    .filter((e) => Number(e.total_with_tax) > 0)
    .map((e) => ({ id: e.id, title: e.title, subtotal: subtotalFromTotal(e.total_with_tax, e.tax_rate ?? 0.1) }));
};

// ============================================================
// 顧客一覧取得（フォームのプルダウン用）
// ============================================================
export const fetchCustomers = async () => {
  const { data, error } = await supabase
    .from('Customers')
    .select('id, name')
    .order('name');

  if (error) throw error;
  return data;
};

// ============================================================
// 顧客の新規登録
// ============================================================
export const createCustomer = async (name) => {
  const trimmedName = name.trim();

  const { data: existing, error: checkError } = await supabase
    .from('Customers')
    .select('id')
    .eq('name', trimmedName)
    .maybeSingle();

  if (checkError) throw checkError;
  if (existing) throw new Error(`顧客「${trimmedName}」は既に登録されています`);

  const { data, error } = await supabase
    .from('Customers')
    .insert([{ name: trimmedName }])
    .select()
    .single();

  if (error) throw error;
  return data;
};

// ============================================================
// 作業員一覧取得（作成者選択用）
// ============================================================
export const fetchWorkers = async () => {
  const query = (columns) => supabase
    .from('Workers')
    .select(columns)
    .is('resignation_date', null)
    .order('display_order');

  let { data, error } = await query('id, name, stamp_url, subcontractor_id');
  // 下請け会社のマイグレーション（20261112000000）の適用前は subcontractor_id 列が無い（42703）
  if (error?.code === '42703') ({ data, error } = await query('id, name, stamp_url'));
  if (error) throw error;
  // 下請け会社の配置行は、見積の作成者にしない
  return (data || []).filter(w => !w.subcontractor_id);
};

// ============================================================
// 金額計算ユーティリティ
// ============================================================
// EstimatePDF/SheetPaperのシート合計フォールバック（sheetTotal未指定時）と
// calcTotalsのitemTotal算出で、items配列からITEM行のamountだけを合計する
// 同一のreduceがそれぞれべた書きされていたため一本化する（§9.20）。
export const sumItemAmounts = (items) =>
  items.reduce((sum, i) => sum + (i.item_type === ITEM_TYPE.ITEM ? (Number(i.amount) || 0) : 0), 0);

// extraAmount: 明細の外で税抜合計に足す金額（法定福利費・安全費）。NET もこれを含めた額にかける。
export const calcTotals = (items, taxRate = 0.1, netCalcSettings = {}, extraAmount = 0) => {
  const itemTotal = sumItemAmounts(items) + (Number(extraAmount) || 0);

  // NET金額（純工事費）の計算設定
  const { type = 'perc', perc = 95, manualAmount } = netCalcSettings;
  let net;

  if (type === 'perc') {
    // 掛率は先に割ると誤差が乗る（100 × 0.57 = 56.99…）ので、掛けてから割る
    net = floorYen(itemTotal * Number(perc) / 100);
  } else if (type === 'manual') {
    net = Number(manualAmount) || 0;
  } else {
    // 互換性のため: 旧 auto の場合は 100% として計算
    net = itemTotal;
  }

  const subtotal = itemTotal;                   // 税抜合計
  const tax = floorYen(subtotal * taxRate);     // 消費税（切り捨て。DB の floor と同じ）
  const total = subtotal + tax;                 // 税込合計

  return { net, subtotal, tax, total };
};

// EstimateEditor（プレビュー表示・保存ペイロード構築）とEstimatePDF（PDF生成）の
// 3箇所で、鑑の合計を「トップシートのITEM行 + header/estimateのtax_rate・net_calc系
// フィールドから calcTotals を呼ぶ」処理がべた書きされ重複していたため一本化する。
//
// 法定福利費・安全費: source.fixed_fee_config がある見積（show_fixed_fees が false でないとき）は、
// 工事費（ITEM 行の合計）から計算し直して税抜合計に足す（src/utils/fixedFees.js）。
// 保存済みの FIXED 行の金額は見ない（同じ式で計算した値なので一致する）。
// 返り値に itemTotal（工事費）と fixedFees（calcFixedFees の結果 or null）を足す。
export const calcTopSheetTotals = (topSheetItems, source) => {
  const visibleItems = topSheetItems.filter(i => i.item_type === ITEM_TYPE.ITEM);
  const itemTotal = sumItemAmounts(visibleItems);
  const fixedFees = hasActiveFixedFees(source) ? calcFixedFees(itemTotal, source.fixed_fee_config) : null;
  return {
    ...calcTotals(visibleItems, Number(source.tax_rate ?? 0.1), {
      type: source.net_calc_type,
      perc: source.net_perc,
      manualAmount: source.net_amount,
    }, fixedFees?.total ?? 0),
    itemTotal,
    fixedFees,
  };
};

// ============================================================
// 金額フォーマット
// ============================================================
export const formatCurrency = (value) => {
  if (value === null || value === undefined || value === '') return '';
  return Number(value).toLocaleString('ja-JP');
};

// ============================================================
// 担当者（関係者）の取得
// ============================================================
export const fetchOfficeStaff = async () => {
  const { data, error } = await supabase
    .from('office_staff')
    .select('*')
    .order('id', { ascending: true });

  if (error) throw error;
  return data;
};

// ============================================================
// システム設定の取得（id=1 固定行）
// ============================================================
export const fetchSystemSettings = async () => {
  const { data, error } = await supabase
    .from('system_settings')
    .select('*')
    .eq('id', 1)
    .single();

  // PGRST116 = row not found → 空オブジェクトで返す
  if (error && error.code !== 'PGRST116') throw error;
  const settings = data || {};

  // stamps バケットは private のため、印影はPDF・プレビューから参照できる署名付きURLに変換して返す。
  // 変換失敗時（画像削除済み等）は null にして印影なしでPDF生成を続行する
  const [companyUrl, representativeUrl] = await Promise.all([
    getStampSignedUrl(settings.stamp_company_url).catch((e) => {
      console.error('社印の署名付きURL取得エラー:', e);
      return null;
    }),
    getStampSignedUrl(settings.stamp_representative_url).catch((e) => {
      console.error('代表印の署名付きURL取得エラー:', e);
      return null;
    }),
  ]);

  return {
    ...settings,
    stamp_company_url: companyUrl,
    stamp_representative_url: representativeUrl,
  };
};
