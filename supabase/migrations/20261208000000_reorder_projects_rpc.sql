-- 2026-12-08 弱点洗い出しの最優先対応: 現場カンバンの並べ替え・移動を 1 トランザクションの RPC にする（画面の古い値で全現場の status / show_on_home を書き戻していた）

-- ---------------------------------------------------------
-- A. 現場の並べ替え・移動
--   p_ordered_ids : 画面で並べた現場 ID の順（この順に order を 1 から振る）
--   p_moved_id    : 動かした現場（status / show_on_home はこの 1 件だけ変える）
--   p_status      : 動かした先のステータス
-- 画面に無い現場（他の端末で追加されたもの）は、今の order の順で末尾に回す。
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reorder_projects(
  p_ordered_ids bigint[], p_moved_id bigint, p_status text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_ids bigint[];
  v_change_ids bigint[];
  v_change_orders bigint[];
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '現場の並べ替えをする権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('見積', '予定', '施工中', '完了') THEN
    RAISE EXCEPTION 'ステータスの指定が不正です。' USING ERRCODE = '22023';
  END IF;

  -- 2 人が同時に並べ替えたときに order の一意制約でぶつからないよう、並べ替え同士は順番に行う
  PERFORM pg_advisory_xact_lock(hashtext('public.reorder_projects'));

  IF p_moved_id IS NOT NULL THEN
    UPDATE public."Projects" SET status = p_status, show_on_home = true WHERE id = p_moved_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '現場が見つかりません。ほかの端末で削除された可能性があります。画面を読み込み直してください。'
        USING ERRCODE = 'P0002';
    END IF;
  END IF;

  SELECT array_agg(s.id ORDER BY s.pos NULLS LAST, s.ord, s.id) INTO v_ids
    FROM (SELECT p.id, array_position(p_ordered_ids, p.id) AS pos, p."order" AS ord
            FROM public."Projects" p) s;
  IF v_ids IS NULL THEN
    RETURN;
  END IF;

  -- order が変わる行だけを、いったん負の値に退避してから書き戻す（一意制約 Projects_order_key を避ける）
  SELECT array_agg(u.id ORDER BY u.ord), array_agg(u.ord ORDER BY u.ord)
    INTO v_change_ids, v_change_orders
    FROM unnest(v_ids) WITH ORDINALITY AS u(id, ord)
    JOIN public."Projects" p ON p.id = u.id
   WHERE p."order" IS DISTINCT FROM u.ord;
  IF v_change_ids IS NULL THEN
    RETURN;
  END IF;

  UPDATE public."Projects" SET "order" = -id WHERE id = ANY (v_change_ids);
  UPDATE public."Projects" p SET "order" = t.new_order
    FROM unnest(v_change_ids, v_change_orders) AS t(id, new_order)
   WHERE p.id = t.id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.reorder_projects(bigint[], bigint, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.reorder_projects(bigint[], bigint, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
