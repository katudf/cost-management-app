-- 原価集計の RPC（docs/roadmap.md P2-1）
--   管理画面は完了した現場の明細（工種・日報）を読まないため、一覧の損益が「未集計」だった。
--   明細の代わりに、工種ごとの実績と、協力業者費・移動時間の合計だけを返す。
--   予測着地・予測損益の計算式は画面側（src/utils/projectUtils.js）だけに置き、ここには書かない。
--
--   items: [{ target, actual, progress }]。その現場の工種（ProjectTasks）に紐づく日報だけを数える（画面側と同じ）。
--   協力業者費: 請負期間外の記録の 人数 × 単価 + 請負契約の契約金額（請負の判定は _subcontractor_in_ukeoi が正本）

CREATE OR REPLACE FUNCTION public.get_project_cost_summaries(p_project_ids bigint[])
RETURNS TABLE (project_id bigint, items jsonb, subcontractor_cost numeric, travel_hours numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '原価を取得する権限がありません。' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH ids AS (
    SELECT DISTINCT p.id FROM public."Projects" p WHERE p.id = ANY (p_project_ids)
  ), actuals AS (
    SELECT r.project_id AS pid, r.project_task_id AS tid, sum(COALESCE(r.hours, 0)) AS hours
      FROM public."TaskRecords" r
     WHERE r.project_id IN (SELECT ids.id FROM ids)
     GROUP BY 1, 2
  ), tasks AS (
    SELECT t."projectId" AS pid,
           jsonb_agg(jsonb_build_object(
             'target', COALESCE(t.target_hours, 0),
             'actual', COALESCE(a.hours, 0),
             'progress', COALESCE(t.progress_percentage, 0)
           ) ORDER BY t.id) AS items
      FROM public."ProjectTasks" t
      LEFT JOIN actuals a ON a.pid = t."projectId" AND a.tid = t.id
     WHERE t."projectId" IN (SELECT ids.id FROM ids)
     GROUP BY 1
  ), joyo AS (
    SELECT s.project_id::bigint AS pid, sum(s.worker_count * COALESCE(s.unit_price, 0)) AS cost
      FROM public."SubcontractorRecords" s
     WHERE s.project_id IN (SELECT ids.id FROM ids)
       AND NOT public._subcontractor_in_ukeoi(s.project_id::bigint, s.subcontractor_id, s.date)
     GROUP BY 1
  ), ukeoi AS (
    SELECT c.project_id::bigint AS pid, sum(COALESCE(c.contract_amount, 0)) AS cost
      FROM public."SubcontractContracts" c
     WHERE c.project_id IN (SELECT ids.id FROM ids) AND c.type = '請負'
     GROUP BY 1
  ), travel AS (
    SELECT d.project_id AS pid, sum(COALESCE(d.travel_hours, 0)) AS hours
      FROM public."WorkerDailyDepartures" d
     WHERE d.project_id IN (SELECT ids.id FROM ids)
     GROUP BY 1
  )
  SELECT ids.id,
         COALESCE(tasks.items, '[]'::jsonb),
         (COALESCE(joyo.cost, 0) + COALESCE(ukeoi.cost, 0))::numeric,
         COALESCE(travel.hours, 0)::numeric
    FROM ids
    LEFT JOIN tasks ON tasks.pid = ids.id
    LEFT JOIN joyo ON joyo.pid = ids.id
    LEFT JOIN ukeoi ON ukeoi.pid = ids.id
    LEFT JOIN travel ON travel.pid = ids.id
   ORDER BY ids.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_project_cost_summaries(bigint[]) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_project_cost_summaries(bigint[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
