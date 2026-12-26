-- =========================================================
-- 見積の明細ごとの材料原価（社内用）
-- 設計: docs/specs/estimate-material-cost.md
--
-- - estimate_item_costs: 明細 1 行に 1 件。仕入単価を含むので、管理者・事務だけが読める
-- - save_estimate_items_v2(): 各明細の cost を、明細と同じトランザクションで保存する
--   （引数は変えない。save_estimate_v3 は中でこの関数を呼ぶので、そのまま使える）
-- - coating_system_steps: 選んだ使用量を仕様にも持たせる。作業員も読めるので、単価は入れない
-- 選択肢（使用量の数え方・費用の区分と入れ方）は、src/utils/constants.js に置く定数と同じ値にすること
-- =========================================================

CREATE TABLE IF NOT EXISTS public.estimate_item_costs (
  estimate_item_id bigint PRIMARY KEY REFERENCES public.estimate_items(id) ON DELETE CASCADE,
  estimate_id bigint NOT NULL REFERENCES public.estimates(id) ON DELETE CASCADE,
  -- 仕様は論理削除なので、参照は切れない。SET NULL にすると、ロック中の見積の更新になって止まる
  coating_system_id bigint REFERENCES public.coating_systems(id),
  coating_system_name text,
  paint_area numeric,
  steps jsonb NOT NULL DEFAULT '[]',
  other_costs jsonb NOT NULL DEFAULT '[]',
  is_no_cost boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT estimate_item_costs_paint_area_check CHECK (paint_area >= 0),
  CONSTRAINT estimate_item_costs_no_cost_check CHECK (
    NOT is_no_cost OR (coating_system_id IS NULL AND steps = '[]'::jsonb AND other_costs = '[]'::jsonb))
);
COMMENT ON TABLE public.estimate_item_costs IS '見積の明細ごとの材料原価（社内用）。仕入単価を含むので、管理者・事務だけが読める。見積書には出さない';
COMMENT ON COLUMN public.estimate_item_costs.coating_system_name IS '選んだ時点の仕様の名前';
COMMENT ON COLUMN public.estimate_item_costs.paint_area IS '塗る面積（㎡）。NULL なら明細の数量を使う';
COMMENT ON COLUMN public.estimate_item_costs.steps IS '工程ごとの製品・使用量・回数・単価の写し。仕入単価が変わっても、過去の見積の原価は変わらない';
COMMENT ON COLUMN public.estimate_item_costs.other_costs IS '塗料以外の費用（材料・外注）';
COMMENT ON COLUMN public.estimate_item_costs.is_no_cost IS '費用なし（手間だけ）の行。原価未設定と区別する';

CREATE INDEX IF NOT EXISTS estimate_item_costs_estimate_idx ON public.estimate_item_costs (estimate_id);
CREATE INDEX IF NOT EXISTS estimate_item_costs_system_idx ON public.estimate_item_costs (coating_system_id);

ALTER TABLE public.estimate_item_costs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS estimate_item_costs_office_all ON public.estimate_item_costs;
CREATE POLICY estimate_item_costs_office_all ON public.estimate_item_costs
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.current_staff_role() = 'office')
  WITH CHECK (public.is_admin() OR public.current_staff_role() = 'office');
REVOKE ALL ON public.estimate_item_costs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.estimate_item_costs TO authenticated;

-- ---------------------------------------------------------
-- 中身の確認。計算に使う数と選択肢だけを見る（決まっていない値は null のまま保存できる）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._estimate_cost_number_ok(p_value jsonb, p_allow_zero boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE COALESCE(jsonb_typeof(p_value), 'null')
    WHEN 'null' THEN true
    WHEN 'number' THEN p_value::numeric > 0 OR (p_allow_zero AND p_value::numeric = 0)
    ELSE false END;
$$;
REVOKE ALL ON FUNCTION public._estimate_cost_number_ok(jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._estimate_cost_number_ok(jsonb, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.validate_estimate_item_cost()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM estimate_items i
    WHERE i.id = NEW.estimate_item_id AND i.estimate_id = NEW.estimate_id AND i.item_type = 'item'
  ) THEN
    RAISE EXCEPTION '材料原価は、同じ見積の明細の行にだけ付けられます。' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(NEW.steps) <> 'array' OR jsonb_typeof(NEW.other_costs) <> 'array' THEN
    RAISE EXCEPTION '材料原価の形式が正しくありません。' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.steps) AS t(s)
    WHERE jsonb_typeof(s) <> 'object'
       OR NOT _estimate_cost_number_ok(s->'usage_rate', false)
       OR NOT _estimate_cost_number_ok(s->'coat_count', false)
       OR NOT _estimate_cost_number_ok(s->'unit_price', true)
       OR COALESCE(s->>'usage_unit', 'kg/㎡') NOT IN ('kg/㎡', 'g/㎡', 'L/㎡', 'mL/㎡')
       OR COALESCE(s->>'usage_basis', '合計') NOT IN ('1回あたり', '合計')
       OR COALESCE(s->>'price_unit', 'kg') NOT IN ('kg', 'L')
  ) THEN
    RAISE EXCEPTION '材料原価の工程に、正しくない値があります。使用量・回数・単価を確認してください。' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.other_costs) AS t(c)
    WHERE jsonb_typeof(c) <> 'object'
       OR NOT _estimate_cost_number_ok(c->'amount', true)
       OR COALESCE(c->>'kind', '') NOT IN ('材料', '外注')
       OR COALESCE(c->>'method', '') NOT IN ('㎡あたり', '一式')
  ) THEN
    RAISE EXCEPTION 'その他の費用に、正しくない値があります。区分と金額を確認してください。' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.validate_estimate_item_cost() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validate_estimate_item_cost ON public.estimate_item_costs;
CREATE TRIGGER trg_validate_estimate_item_cost BEFORE INSERT OR UPDATE ON public.estimate_item_costs
FOR EACH ROW EXECUTE FUNCTION public.validate_estimate_item_cost();
-- 下書き以外の見積では、明細と同じく書き込みを止める
DROP TRIGGER IF EXISTS trg_protect_estimate_item_costs_content ON public.estimate_item_costs;
CREATE TRIGGER trg_protect_estimate_item_costs_content BEFORE INSERT OR UPDATE OR DELETE ON public.estimate_item_costs
FOR EACH ROW EXECUTE FUNCTION public.protect_estimate_child_content();

-- ---------------------------------------------------------
-- 塗装仕様の工程に、選んだ使用量を持たせる
-- ---------------------------------------------------------
ALTER TABLE public.coating_system_steps
  ADD COLUMN IF NOT EXISTS usage_rate numeric,
  ADD COLUMN IF NOT EXISTS usage_unit text,
  ADD COLUMN IF NOT EXISTS usage_basis text;
ALTER TABLE public.coating_system_steps
  DROP CONSTRAINT IF EXISTS coating_system_steps_usage_check;
ALTER TABLE public.coating_system_steps
  ADD CONSTRAINT coating_system_steps_usage_check CHECK (
    (usage_rate IS NULL OR (usage_rate > 0 AND usage_unit IS NOT NULL))
    AND (usage_unit IS NULL OR usage_unit IN ('kg/㎡', 'g/㎡', 'L/㎡', 'mL/㎡'))
    AND (usage_basis IS NULL OR usage_basis IN ('1回あたり', '合計')));
COMMENT ON COLUMN public.coating_system_steps.usage_rate IS '見積の材料原価に使う使用量。NULL なら製品の標準使用量を使う。作業員も読めるので単価は書かない';
COMMENT ON COLUMN public.coating_system_steps.usage_basis IS '使用量が 1 回あたりか、塗り回数の合計か';

-- ---------------------------------------------------------
-- 明細の保存。20261001000000 の定義に、原価（cost）の確認と保存を足したもの
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_estimate_items_v2(p_estimate_id bigint, p_sheets jsonb, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sheet_ids uuid[] := '{}';
  v_sheet_id  uuid;
  v_elem      jsonb;
  v_ord       int := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_admin() OR public.current_staff_role() = 'office', false) THEN
    RAISE EXCEPTION '権限がありません';
  END IF;
  PERFORM 1 FROM public.estimates WHERE id=p_estimate_id AND status='draft' AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '保存できる下書き見積が見つかりません。'; END IF;
  IF jsonb_typeof(p_sheets) IS DISTINCT FROM 'array' OR jsonb_array_length(p_sheets)=0
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'シート・明細の形式が不正です。';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_sheets) t(s)
    WHERE NULLIF(s->>'id','') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.estimate_sheets es WHERE es.id=(s->>'id')::uuid AND es.estimate_id=p_estimate_id
    )
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_sheets) t(s)
    WHERE NULLIF(s->>'id','') IS NOT NULL GROUP BY s->>'id' HAVING count(*)>1
  ) THEN RAISE EXCEPTION 'シートが所属見積に存在しないか重複しています。'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) t(elem)
    WHERE NULLIF(elem->>'sheet_index','') IS NULL
       OR (elem->>'sheet_index')::int NOT BETWEEN 0 AND jsonb_array_length(p_sheets)-1
       OR (NULLIF(elem->>'linked_sheet_index','') IS NOT NULL AND
           (elem->>'linked_sheet_index')::int NOT BETWEEN 0 AND jsonb_array_length(p_sheets)-1)
       OR (NULLIF(elem->>'linked_item_index','') IS NOT NULL AND
           (elem->>'linked_item_index')::int NOT BETWEEN 0 AND jsonb_array_length(p_items)-1)
  ) THEN RAISE EXCEPTION '明細のシート・リンク参照が不正です。'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) t(elem)
    WHERE elem ? 'cost' AND jsonb_typeof(elem->'cost') NOT IN ('object', 'null')
  ) THEN RAISE EXCEPTION '材料原価の形式が正しくありません。' USING ERRCODE = '22023'; END IF;
  -- 原価を知らない古い画面から保存すると、明細の入れ直しで原価が黙って消えるので止める
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) t(elem) WHERE NOT elem ? 'cost')
     AND EXISTS (SELECT 1 FROM public.estimate_item_costs c WHERE c.estimate_id = p_estimate_id) THEN
    RAISE EXCEPTION 'この見積には材料原価が入っています。原価が消えるのを防ぐため保存を止めました。画面を読み込み直してから保存してください。'
      USING ERRCODE = 'PT409';
  END IF;

  DELETE FROM public.estimate_sheets es
  WHERE es.estimate_id = p_estimate_id
    AND es.id NOT IN (
      SELECT NULLIF(t.s->>'id', '')::uuid
      FROM jsonb_array_elements(COALESCE(p_sheets, '[]'::jsonb)) AS t(s)
      WHERE NULLIF(t.s->>'id', '') IS NOT NULL
    );

  FOR v_elem IN SELECT s FROM jsonb_array_elements(COALESCE(p_sheets, '[]'::jsonb)) AS t(s)
  LOOP
    v_ord := v_ord + 1;
    v_sheet_id := NULLIF(v_elem->>'id', '')::uuid;
    IF v_sheet_id IS NULL THEN
      INSERT INTO public.estimate_sheets (estimate_id, sort_order, title)
      VALUES (p_estimate_id, v_ord, v_elem->>'title')
      RETURNING id INTO v_sheet_id;
    ELSE
      UPDATE public.estimate_sheets
      SET sort_order = v_ord, title = v_elem->>'title'
      WHERE id = v_sheet_id AND estimate_id = p_estimate_id;
    END IF;
    v_sheet_ids := array_append(v_sheet_ids, v_sheet_id);
  END LOOP;

  DELETE FROM public.estimate_items
  WHERE estimate_id = p_estimate_id;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RETURN jsonb_build_object('sheet_ids', to_jsonb(v_sheet_ids));
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) AS t(elem)
    WHERE NULLIF(t.elem->>'linked_sheet_index', '') IS NOT NULL
      AND (t.elem->>'linked_sheet_index')::int = (t.elem->>'sheet_index')::int
  ) THEN
    RAISE EXCEPTION 'linked_sheet_index must not reference own sheet';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord)
    WHERE NULLIF(t.elem->>'linked_item_index', '') IS NOT NULL
      AND (
        (t.elem->>'linked_item_index')::int = (t.ord - 1)::int
        OR COALESCE((
          SELECT t2.elem2->>'item_type'
          FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t2(elem2, ord2)
          WHERE (t2.ord2 - 1)::int = (t.elem->>'linked_item_index')::int
        ), '') <> 'category'
      )
  ) THEN
    RAISE EXCEPTION 'linked_item_index must reference a category row';
  END IF;

  INSERT INTO public.estimate_items (
    estimate_id,
    sheet_id,
    linked_sheet_id,
    sort_order,
    item_type,
    category_symbol,
    name,
    spec,
    quantity,
    unit,
    unit_price,
    amount,
    note
  )
  SELECT
    p_estimate_id,
    v_sheet_ids[NULLIF(t.elem->>'sheet_index', '')::int + 1],
    CASE WHEN NULLIF(t.elem->>'linked_sheet_index', '') IS NOT NULL
         THEN v_sheet_ids[(t.elem->>'linked_sheet_index')::int + 1]
    END,
    (t.ord - 1)::int,
    t.elem->>'item_type',
    t.elem->>'category_symbol',
    COALESCE(t.elem->>'name', ''),
    t.elem->>'spec',
    NULLIF(t.elem->>'quantity', '')::numeric,
    t.elem->>'unit',
    NULLIF(t.elem->>'unit_price', '')::numeric,
    NULLIF(t.elem->>'amount', '')::numeric,
    t.elem->>'note'
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord);

  UPDATE public.estimate_items i
  SET linked_category_item_id = tgt.id
  FROM (
    SELECT (t.ord - 1)::int AS idx,
           (t.elem->>'linked_item_index')::int AS linked_idx
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord)
    WHERE NULLIF(t.elem->>'linked_item_index', '') IS NOT NULL
  ) src
  JOIN public.estimate_items tgt
    ON tgt.estimate_id = p_estimate_id AND tgt.sort_order = src.linked_idx
  WHERE i.estimate_id = p_estimate_id AND i.sort_order = src.idx;

  -- 原価。明細の id は保存のたびに変わるので、入れ直した明細に並び順で結び付ける（古い原価は明細と一緒に消えている）
  INSERT INTO public.estimate_item_costs (
    estimate_item_id, estimate_id, coating_system_id, coating_system_name, paint_area, steps, other_costs, is_no_cost
  )
  SELECT i.id, p_estimate_id,
         (t.elem->'cost'->>'coating_system_id')::bigint,
         NULLIF(btrim(t.elem->'cost'->>'coating_system_name'), ''),
         NULLIF(t.elem->'cost'->>'paint_area', '')::numeric,
         COALESCE(NULLIF(t.elem->'cost'->'steps', 'null'::jsonb), '[]'::jsonb),
         COALESCE(NULLIF(t.elem->'cost'->'other_costs', 'null'::jsonb), '[]'::jsonb),
         COALESCE((t.elem->'cost'->>'is_no_cost')::boolean, false)
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(elem, ord)
  JOIN public.estimate_items i ON i.estimate_id = p_estimate_id AND i.sort_order = (t.ord - 1)::int
  WHERE jsonb_typeof(t.elem->'cost') = 'object';

  RETURN jsonb_build_object('sheet_ids', to_jsonb(v_sheet_ids));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.save_estimate_items_v2(bigint,jsonb,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_estimate_items_v2(bigint,jsonb,jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
