-- トップ画面の「お知らせ」をシステム管理者が選んで消す（docs/specs/paid-leave.md §15 T8）。
-- 消すのは出来事の記録だけ（申請そのものは変えない）。お知らせは全員で同じものを見るので、消すと全員の画面から消える。
-- 消せるのはシステム管理者だけ（is_system_admin()。管理者・事務は消せない）。
-- 前提: 20261221000000_leave_feed.sql

CREATE OR REPLACE FUNCTION public.delete_paid_leave_events(p_ids bigint[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF NOT public.is_system_admin() THEN
    RAISE EXCEPTION 'お知らせを消せるのはシステム管理者だけです。' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.paid_leave_events e WHERE e.id = ANY(COALESCE(p_ids, ARRAY[]::bigint[]));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_paid_leave_events(bigint[]) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_paid_leave_events(bigint[]) TO authenticated;
