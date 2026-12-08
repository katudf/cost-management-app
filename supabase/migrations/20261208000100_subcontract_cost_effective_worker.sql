-- 2026-12-08 弱点洗い出しの最優先対応: 職長向けの協力業者費 RPC が、呼び出し側の申告（作業員 ID・氏名）をそのまま信じていたのを、本人に固定する

-- ---------------------------------------------------------
-- B. 職長向けの協力業者費（20261112000000 版から、権限の判定だけを変更）
--   作業員の個人アカウントは _effective_worker で本人に固定する。閲覧者は通さない。
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_project_subcontract_cost(
  p_project_id bigint, p_worker_id bigint, p_worker_name text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_joyo numeric;
  v_ukeoi numeric;
  v_worker_id bigint;
  v_worker text;
BEGIN
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_worker_id, p_worker_name) e;
  IF NOT (public.is_office_or_admin()
          OR (COALESCE(public.current_staff_role() = 'worker', false)
              AND public.is_declared_foreman(p_project_id, v_worker_id, v_worker))) THEN
    RAISE EXCEPTION '協力業者費を取得する権限がありません。' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(sum(r.worker_count * COALESCE(r.unit_price, 0)), 0) INTO v_joyo
    FROM public."SubcontractorRecords" r
   WHERE r.project_id = p_project_id
     AND NOT public._subcontractor_in_ukeoi(r.project_id::bigint, r.subcontractor_id, r.date);

  SELECT COALESCE(sum(c.contract_amount), 0) INTO v_ukeoi
    FROM public."SubcontractContracts" c
   WHERE c.project_id = p_project_id AND c.type = '請負';

  RETURN v_joyo + v_ukeoi;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_project_subcontract_cost(bigint, bigint, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_project_subcontract_cost(bigint, bigint, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
