-- =========================================================
-- 有給管理: 手で追加した付与・手での修正を消す（docs/specs/paid-leave.md §10）
--
-- 1. delete_paid_leave_grant: 手で追加した付与（source = 'manual'）を、その修正ごと消す
-- 2. delete_paid_leave_adjustment: 手での修正を 1 件消す
-- どちらも、その付与分から引いていた承認済みの有給を、古い付与分から引き直す（_allocate_paid_leave_usage）。
-- 事務・管理者だけ。自動の案・移行の付与は消せない（外す・修正で直す）。
--
-- 前提: 20261215010000_paid_leave_requests.sql
-- =========================================================

-- その付与分から引いていた承認済みの申請を、取得日の順に引き直す
CREATE OR REPLACE FUNCTION public._reallocate_paid_leave_requests(p_request_ids bigint[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id bigint;
BEGIN
  FOR v_id IN
    SELECT r.id FROM paid_leave_requests r
     WHERE r.id = ANY(COALESCE(p_request_ids, ARRAY[]::bigint[])) AND r.status = 'approved'
     ORDER BY r.leave_date, r.id
  LOOP
    PERFORM public._allocate_paid_leave_usage(v_id);
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._reallocate_paid_leave_requests(bigint[]) FROM anon, authenticated, PUBLIC;

CREATE OR REPLACE FUNCTION public.delete_paid_leave_grant(p_grant_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_grant paid_leave_grants%ROWTYPE;
  v_requests bigint[];
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '有給の付与を消せるのは事務・管理者だけです。' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_grant FROM paid_leave_grants WHERE id = p_grant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '付与が見つかりません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  IF v_grant.source <> 'manual' THEN
    RAISE EXCEPTION '消せるのは手で追加した付与だけです（自動の案・移行の付与は、手での修正で直してください）。' USING ERRCODE = '22023';
  END IF;

  -- 同じ人の申請・承認と同時に動かない
  PERFORM pg_advisory_xact_lock(hashtextextended('paid_leave:' || v_grant.worker_id::text, 0));
  PERFORM 1 FROM paid_leave_grants WHERE id = p_grant_id FOR UPDATE;

  SELECT array_agg(DISTINCT u.request_id) INTO v_requests FROM paid_leave_usages u WHERE u.grant_id = p_grant_id;
  DELETE FROM paid_leave_usages WHERE grant_id = p_grant_id;
  DELETE FROM paid_leave_adjustments WHERE grant_id = p_grant_id;
  DELETE FROM paid_leave_grants WHERE id = p_grant_id;
  PERFORM public._reallocate_paid_leave_requests(v_requests);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_paid_leave_grant(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_paid_leave_grant(bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_paid_leave_adjustment(p_adjustment_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_adj paid_leave_adjustments%ROWTYPE;
  v_grant paid_leave_grants%ROWTYPE;
  v_total numeric;
  v_requests bigint[];
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '有給の修正を消せるのは事務・管理者だけです。' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_adj FROM paid_leave_adjustments WHERE id = p_adjustment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '修正が見つかりません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_grant FROM paid_leave_grants WHERE id = v_adj.grant_id;

  PERFORM pg_advisory_xact_lock(hashtextextended('paid_leave:' || v_grant.worker_id::text, 0));
  PERFORM 1 FROM paid_leave_grants WHERE id = v_grant.id FOR UPDATE;

  -- 消したあとの付与日数がマイナスにならないこと（add_paid_leave_adjustment と同じ決まり）
  SELECT v_grant.days + COALESCE(sum(a.delta_days), 0) INTO v_total
    FROM paid_leave_adjustments a WHERE a.grant_id = v_grant.id AND a.id <> p_adjustment_id;
  IF v_total < 0 THEN
    RAISE EXCEPTION 'この修正を消すと、付与日数がマイナスになります。先にほかの修正を消してください。' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT u.request_id) INTO v_requests FROM paid_leave_usages u WHERE u.grant_id = v_grant.id;
  DELETE FROM paid_leave_adjustments WHERE id = p_adjustment_id;
  PERFORM public._reallocate_paid_leave_requests(v_requests);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_paid_leave_adjustment(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_paid_leave_adjustment(bigint) TO authenticated;
