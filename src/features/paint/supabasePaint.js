import { supabase } from '../../lib/supabase';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { sortUsageRates } from '../../utils/paintUsageUtils';

// =============================
// マスタ取得（選択肢用）
// =============================

/**
 * メーカー・工程区分・分類軸+タグを一括取得する
 * @returns {Promise<{manufacturers: Array, processRoles: Array, axes: Array}>}
 *   axes は各要素に tags 配列（sort_order順）を含む
 */
export const fetchPaintMasters = async () => {
  const [manufacturersRes, rolesRes, axesRes, tagsRes, standardsRes, abbreviationsRes] = await Promise.all([
    supabase.from('paint_manufacturers').select('*').order('name', { ascending: true }),
    supabase.from('paint_process_roles').select('*').order('sort_order', { ascending: true }),
    supabase.from('paint_classification_axes').select('*').order('id', { ascending: true }),
    supabase.from('paint_classification_tags').select('*').order('sort_order', { ascending: true }),
    supabase.from('paint_standards').select('*').order('sort_order', { ascending: true }),
    supabase.from('paint_abbreviations').select('*').order('sort_order', { ascending: true }),
  ]);

  for (const res of [manufacturersRes, rolesRes, axesRes, tagsRes, standardsRes, abbreviationsRes]) {
    if (res.error) throw res.error;
  }

  const axes = (axesRes.data || []).map((axis) => ({
    ...axis,
    tags: (tagsRes.data || []).filter((t) => t.axis_id === axis.id),
  }));

  return {
    manufacturers: manufacturersRes.data || [],
    processRoles: rolesRes.data || [],
    axes,
    standards: standardsRes.data || [],
    abbreviations: abbreviationsRes.data || [],
  };
};

// =============================
// 塗料製品
// =============================

/**
 * 塗料製品の一覧・検索
 * @param {Object} filters
 * @param {number|null} filters.manufacturerId
 * @param {number|null} filters.processRoleId
 * @param {number[]} filters.tagIds - 指定タグを「すべて」持つ製品に絞る（AND条件）
 * @param {string} filters.search - 製品名・品番の部分一致
 */
export const fetchPaintProducts = async ({ manufacturerId = null, processRoleId = null, tagIds = [], search = '' } = {}) => {
  let query = supabase
    .from('paint_products')
    .select(`
      *,
      manufacturer:paint_manufacturers(id, name),
      process_role:paint_process_roles(id, name, sort_order),
      tags:paint_product_tags(tag_id),
      usage_rates:paint_product_usage_rates(*)
    `)
    .is('deleted_at', null)
    .order('name', { ascending: true });

  if (manufacturerId) query = query.eq('manufacturer_id', manufacturerId);
  if (processRoleId) query = query.eq('process_role_id', processRoleId);
  if (search && search.trim()) {
    const term = search.trim();
    query = query.or(`name.ilike.%${term}%,product_code.ilike.%${term}%`);
  }

  const { data, error } = await query;
  if (error) throw error;

  const products = (data || []).map((p) => ({
    ...p,
    tagIds: (p.tags || []).map((t) => t.tag_id),
    usageRates: sortUsageRates(p.usage_rates),
  }));

  if (tagIds.length === 0) return products;
  return products.filter((p) => tagIds.every((tagId) => p.tagIds.includes(tagId)));
};

/** 製品名の部分一致検索（仕入帳の紐付け候補用） */
export const searchPaintProductsByName = async (term, limit = 20) => {
  if (!term || !term.trim()) return [];
  const { data, error } = await supabase
    .from('paint_products')
    .select('id, name, product_code, manufacturer:paint_manufacturers(id, name)')
    .is('deleted_at', null)
    .or(`name.ilike.%${term.trim()}%,product_code.ilike.%${term.trim()}%`)
    .order('name', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data || [];
};

/** id 指定での製品取得（仕入帳の紐付け表示用） */
export const fetchPaintProductsByIds = async (ids) => {
  if (!ids || ids.length === 0) return [];
  const { data, error } = await supabase
    .from('paint_products')
    .select('id, name, product_code, manufacturer:paint_manufacturers(id, name)')
    .in('id', ids);
  if (error) throw error;
  return data || [];
};

const syncProductTags = async (productId, tagIds) => {
  const { error: delError } = await supabase
    .from('paint_product_tags')
    .delete()
    .eq('product_id', productId);
  if (delError) throw delError;

  if (tagIds && tagIds.length > 0) {
    const rows = tagIds.map((tagId) => ({ product_id: productId, tag_id: tagId }));
    const { error: insError } = await supabase.from('paint_product_tags').insert(rows);
    if (insError) throw insError;
  }
};

/** 製品に紐づく規格認証（JIS/JASS）を全置換する */
const syncProductStandards = async (productId, standardIds) => {
  const { error: delError } = await supabase
    .from('paint_product_standards')
    .delete()
    .eq('product_id', productId);
  if (delError) throw delError;

  if (standardIds && standardIds.length > 0) {
    const rows = standardIds.map((standardId) => ({ product_id: productId, standard_id: standardId }));
    const { error: insError } = await supabase.from('paint_product_standards').insert(rows);
    if (insError) throw insError;
  }
};

/** 製品の標準使用量を全置換する。usageRates は並び順の配列で、先頭が代表 */
const saveUsageRates = async (productId, usageRates) => {
  const { error } = await supabase.rpc('save_paint_usage_rates', { p_product_id: productId, p_rates: usageRates });
  if (error) throw error;
};

/** 塗料製品の新規登録（タグ・規格認証・標準使用量を同時付与） */
export const createPaintProduct = async (product, { tagIds = [], standardIds = [], usageRates = [] } = {}) => {
  const { data, error } = await supabase
    .from('paint_products')
    .insert([product])
    .select()
    .single();
  if (error) throw error;
  await syncProductTags(data.id, tagIds);
  await syncProductStandards(data.id, standardIds);
  if (usageRates.length > 0) await saveUsageRates(data.id, usageRates);
  return data;
};

/** 塗料製品の更新（タグは全置換。規格認証と標準使用量は渡したときだけ全置換し、省くと今のまま残す） */
export const updatePaintProduct = async (id, product, { tagIds = [], standardIds = null, usageRates = null } = {}) => {
  const { data, error } = await supabase
    .from('paint_products')
    .update({ ...product, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  await syncProductTags(id, tagIds);
  if (standardIds) await syncProductStandards(id, standardIds);
  if (usageRates) await saveUsageRates(id, usageRates);
  return data;
};

/** 塗料製品の論理削除 */
export const deletePaintProduct = async (id) => {
  const { error } = await supabase
    .from('paint_products')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
};

/**
 * 塗料製品の一括新規登録（MDインポート用）
 * @param {Array<{product: Object, tagIds: number[], standardIds: number[], usageRates: Object[]}>} items
 * @returns {Promise<Array>} 作成された製品データ（順序はitemsと対応）
 */
export const createPaintProductsBulk = async (items) => {
  const results = [];
  for (const item of items) {
    const data = await createPaintProduct(item.product, item);
    results.push(data);
  }
  return results;
};

// =============================
// 仕入先台帳との結び付き（docs/specs/paint-from-ledger.md）
// 仕入単価は管理者・事務だけが読める。ほかの権限では RLS により 0 件になる
// =============================

/** 容量ごとの仕入単価（最新と直近 1 年の最安・最高。税抜） */
export const fetchPaintPackagePrices = async () => {
  const { data, error } = await fetchAllPages(() => supabase
    .from('paint_package_prices')
    .select('*')
    .order('package_id', { ascending: true }));
  if (error) throw error;
  return data;
};

/** 製品に結び付いた仕入先台帳の行（新しい順） */
export const fetchPaintPurchaseLines = async (productId) => {
  const { data, error } = await fetchAllPages(() => supabase
    .from('paint_purchase_lines')
    .select('*')
    .eq('product_id', productId)
    .order('entry_date', { ascending: false })
    .order('sort_order', { ascending: false })
    .order('id', { ascending: false }));
  if (error) throw error;
  return data;
};

/** 仕入先台帳の品名と振り分けの状態（未分類・登録済み・対象外） */
export const fetchPaintItemSummaries = async () => {
  const { data, error } = await fetchAllPages(() => supabase
    .from('paint_item_summaries')
    .select('*')
    .order('item_key', { ascending: true }));
  if (error) throw error;
  return data;
};

/**
 * 品名を製品の容量に結び付ける。excludedReason を渡したときは「対象外」にする
 * @param {{ item_key: string, sample_name: string }} item paint_item_summaries の行
 */
export const classifyPaintItem = async (item, {
  productId = null, kind = null, sizeValue = null, sizeUnit = null, color = null, gloss = null, skipPrice = false, excludedReason = null,
}) => {
  const { error } = await supabase.rpc('classify_paint_item', {
    p_item_key: item.item_key,
    p_sample_name: item.sample_name,
    p_product_id: productId,
    p_kind: kind,
    p_size_value: sizeValue,
    p_size_unit: sizeUnit,
    p_color: color,
    p_gloss: gloss,
    p_skip_price: skipPrice,
    p_excluded_reason: excludedReason,
  });
  if (error) throw error;
};

// =============================
// メーカーマスタ
// =============================

export const createManufacturer = async (name) => {
  const { data, error } = await supabase
    .from('paint_manufacturers')
    .insert([{ name }])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateManufacturer = async (id, name) => {
  const { error } = await supabase
    .from('paint_manufacturers')
    .update({ name })
    .eq('id', id);
  if (error) throw error;
};

// 物理削除（製品から参照中の場合は FK 制約エラーが throw される）
export const deleteManufacturer = async (id) => {
  const { error } = await supabase
    .from('paint_manufacturers')
    .delete()
    .eq('id', id);
  if (error) throw error;
};

// =============================
// 工程区分マスタ
// =============================

export const createProcessRole = async ({ name, sort_order }) => {
  const { data, error } = await supabase
    .from('paint_process_roles')
    .insert([{ name, sort_order }])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateProcessRole = async (id, { name, sort_order }) => {
  const { error } = await supabase
    .from('paint_process_roles')
    .update({ name, sort_order })
    .eq('id', id);
  if (error) throw error;
};

export const deleteProcessRole = async (id) => {
  const { error } = await supabase
    .from('paint_process_roles')
    .delete()
    .eq('id', id);
  if (error) throw error;
};

// =============================
// 分類タグマスタ（軸は固定・タグ値のみCRUD）
// =============================

export const createClassificationTag = async ({ axis_id, value, sort_order }) => {
  const { data, error } = await supabase
    .from('paint_classification_tags')
    .insert([{ axis_id, value, sort_order }])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateClassificationTag = async (id, { value, sort_order }) => {
  const { error } = await supabase
    .from('paint_classification_tags')
    .update({ value, sort_order })
    .eq('id', id);
  if (error) throw error;
};

export const deleteClassificationTag = async (id) => {
  const { error } = await supabase
    .from('paint_classification_tags')
    .delete()
    .eq('id', id);
  if (error) throw error;
};

// =============================
// 塗装仕様（組み合わせレシピ）
// =============================

/** 塗装仕様一覧（構成行＋製品情報を含む） */
export const fetchCoatingSystems = async () => {
  const { data, error } = await supabase
    .from('coating_systems')
    .select(`
      *,
      steps:coating_system_steps(
        *,
        process_role:paint_process_roles(id, name, sort_order),
        product:paint_products(
          id, name, product_code, dilution_rate,
          manufacturer:paint_manufacturers(id, name),
          tags:paint_product_tags(tag_id),
          usage_rates:paint_product_usage_rates(id, sort_order, rate_min, rate_max, unit)
        )
      ),
      variants:coating_system_variants(*),
      abbreviations:coating_system_abbreviations(
        abbreviation:paint_abbreviations(id, code, name, sort_order)
      ),
      primary_product:paint_products!coating_systems_primary_product_id_fkey(id, name, product_code)
    `)
    .is('deleted_at', null)
    .order('name', { ascending: true });
  if (error) throw error;

  return (data || []).map((system) => ({
    ...system,
    steps: (system.steps || [])
      .sort((a, b) => a.step_order - b.step_order)
      .map((step) => ({ ...step, product: step.product && { ...step.product, usageRates: sortUsageRates(step.product.usage_rates) } })),
  }));
};

export const createCoatingSystem = async ({ name, target_use, description, primary_product_id = null }) => {
  const { data, error } = await supabase
    .from('coating_systems')
    .insert([{ name, target_use, description, primary_product_id }])
    .select()
    .single();
  if (error) throw error;
  return data;
};

export const updateCoatingSystem = async (id, { name, target_use, description, primary_product_id = null }) => {
  const { data, error } = await supabase
    .from('coating_systems')
    .update({ name, target_use, description, primary_product_id, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
};

/** 塗装仕様の論理削除 */
export const deleteCoatingSystem = async (id) => {
  const { error } = await supabase
    .from('coating_systems')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
};

/**
 * 構成行の全置換保存
 * @param {number} systemId
 * @param {Array<{process_role_id: number, product_id: number, coat_count?: number, usage_rate?: number|null, usage_unit?: string|null,
 *   usage_basis?: string|null}>} steps 工程順の配列（step_order はここで振り直す）。使用量が NULL なら製品の標準使用量を使う
 */
export const saveCoatingSystemSteps = async (systemId, steps) => {
  const { error: delError } = await supabase
    .from('coating_system_steps')
    .delete()
    .eq('coating_system_id', systemId);
  if (delError) throw delError;

  if (steps && steps.length > 0) {
    const rows = steps.map((s, i) => ({
      coating_system_id: systemId,
      step_order: i + 1,
      process_role_id: s.process_role_id,
      product_id: s.product_id,
      coat_count: s.coat_count ?? 1,
      usage_rate: s.usage_rate ?? null,
      usage_unit: s.usage_rate == null ? null : s.usage_unit,
      usage_basis: s.usage_rate == null ? null : (s.usage_basis ?? null),
    }));
    const { error: insError } = await supabase.from('coating_system_steps').insert(rows);
    if (insError) throw insError;
  }
};

/** 塗装仕様を構成行ごと登録する。構成行の保存に失敗したら、工程のない仕様を残さない */
export const createCoatingSystemWithSteps = async (system, steps) => {
  const created = await createCoatingSystem(system);
  try {
    await saveCoatingSystemSteps(created.id, steps);
  } catch (error) {
    await deleteCoatingSystem(created.id).catch((e) => console.error('途中まで登録した塗装仕様を消せませんでした:', e));
    throw error;
  }
  return created;
};
