-- 管理者（admin・system_admin）が、すべての有給の承認待ちを決められるようにする（docs/specs/paid-leave.md §16）。
-- 1. decide_paid_leave / decide_paid_leave_group に p_as_admin を足す（既定は false で、今までと同じ動き）。
--    管理者の一覧から決めたときだけ true にする。自分が承認者の画面（「休み」）でまとめて決めたときに、
--    ほかの承認者の段まで決めてしまわないため
-- 2. get_paid_leave_admin_queue: すべての承認待ち（自分の申請を除く）と、今の段の承認者の名前
-- 段は飛ばさない（1 回で決めるのは今の段だけ）。自分の申請は、管理者でも決められない
-- 前提: 20261215010000_paid_leave_requests.sql、20261219000000_leave_range.sql

-- 引数を足すので、古い形を消してから作る（両方残ると、引数 3 つの呼び出しがどちらか決まらない）
DROP FUNCTION IF EXISTS public.decide_paid_leave(bigint, text, text);
DROP FUNCTION IF EXISTS public.decide_paid_leave_group(uuid, text, text);

CREATE OR REPLACE FUNCTION public.decide_paid_leave(p_request_id bigint, p_decision text, p_comment text DEFAULT NULL, p_as_admin boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req paid_leave_requests%ROWTYPE;
  v_step paid_leave_request_steps%ROWTYPE;
  v_me bigint := public.current_employee_id();
  v_approver_active boolean;
  v_as_admin boolean := COALESCE(p_as_admin, false);
  v_assignment bigint;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '承認か却下を選んでください。' USING ERRCODE = '22023';
  END IF;
  IF v_as_admin AND NOT public.is_admin() THEN
    RAISE EXCEPTION '承認者の代わりに決められるのは管理者だけです。' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req FROM paid_leave_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '申請が見つかりません。' USING ERRCODE = '22023';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'この申請はもう承認待ちではありません。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_step FROM paid_leave_request_steps WHERE request_id = p_request_id AND step = v_req.current_step FOR UPDATE;
  SELECT NOT public.is_resigned(w.resignation_date::text) INTO v_approver_active
    FROM "Workers" w WHERE w.id = v_step.approver_worker_id;

  IF COALESCE(v_approver_active, false) THEN
    IF NOT v_as_admin AND (v_me IS NULL OR v_me <> v_step.approver_worker_id) THEN
      RAISE EXCEPTION 'この申請を決められるのは、この段の承認者だけです。' USING ERRCODE = '42501';
    END IF;
  ELSIF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '承認者のいない申請は、事務・管理者が決めます。' USING ERRCODE = '42501';
  END IF;
  IF v_me IS NOT NULL AND v_me = v_req.worker_id THEN
    RAISE EXCEPTION '自分の申請は決められません。' USING ERRCODE = '42501';
  END IF;

  UPDATE paid_leave_request_steps
     SET decision = p_decision, decided_by_worker_id = v_me, decided_by = auth.uid(), decided_at = now(),
         comment = NULLIF(btrim(p_comment), '')
   WHERE request_id = p_request_id AND step = v_req.current_step;

  IF p_decision = 'rejected' THEN
    UPDATE paid_leave_requests SET status = 'rejected', current_step = NULL, decided_at = now() WHERE id = p_request_id;
    -- 日報・配置表から入れた有給は、配置表の行も消す（L3）
    PERFORM public._delete_paid_leave_assignment(v_req.assignment_id);
    RETURN 'rejected';
  END IF;

  IF EXISTS (SELECT 1 FROM paid_leave_request_steps WHERE request_id = p_request_id AND step = v_req.current_step + 1) THEN
    UPDATE paid_leave_requests SET current_step = v_req.current_step + 1 WHERE id = p_request_id;
    RETURN 'pending';
  END IF;

  v_assignment := v_req.assignment_id;
  IF v_assignment IS NULL OR NOT EXISTS (SELECT 1 FROM "Assignments" WHERE id = v_assignment) THEN
    v_assignment := public._insert_paid_leave_assignment(v_req.worker_id, v_req.leave_date, v_req.part);
  END IF;
  UPDATE paid_leave_requests
     SET status = 'approved', current_step = NULL, decided_at = now(), assignment_id = v_assignment
   WHERE id = p_request_id;
  PERFORM public._allocate_paid_leave_usage(p_request_id);
  RETURN 'approved';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.decide_paid_leave(bigint, text, text, boolean) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.decide_paid_leave(bigint, text, text, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.decide_paid_leave_group(p_group_id uuid, p_decision text, p_comment text DEFAULT NULL, p_as_admin boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me bigint := public.current_employee_id();
  v_office boolean := public.is_office_or_admin();
  r record;
  v_result text;
  v_worker bigint;
  v_approved bigint[] := ARRAY[]::bigint[];
  v_next bigint[] := ARRAY[]::bigint[];
  v_rejected bigint[] := ARRAY[]::bigint[];
  s public.system_settings;
  v_comment text := NULLIF(btrim(p_comment), '');
  v_as_admin boolean := COALESCE(p_as_admin, false);
BEGIN
  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'まとまりが見つかりません。' USING ERRCODE = '22023';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '承認か却下を選んでください。' USING ERRCODE = '22023';
  END IF;
  IF v_as_admin AND NOT public.is_admin() THEN
    RAISE EXCEPTION '承認者の代わりに決められるのは管理者だけです。' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.paid_leave_batch', p_group_id::text, true);

  FOR r IN
    SELECT q.id, q.worker_id, st.approver_worker_id,
           (a.id IS NOT NULL AND NOT public.is_resigned(a.resignation_date::text)) AS approver_active
      FROM paid_leave_requests q
      JOIN paid_leave_request_steps st ON st.request_id = q.id AND st.step = q.current_step
      LEFT JOIN "Workers" a ON a.id = st.approver_worker_id
     WHERE q.group_id = p_group_id AND q.status = 'pending'
     ORDER BY q.leave_date, q.id
  LOOP
    CONTINUE WHEN v_me IS NOT NULL AND v_me = r.worker_id;
    CONTINUE WHEN NOT (v_as_admin
                       OR (r.approver_active AND v_me IS NOT NULL AND v_me = r.approver_worker_id)
                       OR (NOT r.approver_active AND v_office));
    v_worker := r.worker_id;
    v_result := public.decide_paid_leave(r.id, p_decision, v_comment, v_as_admin);
    IF v_result = 'approved' THEN
      v_approved := v_approved || r.id;
    ELSIF v_result = 'pending' THEN
      v_next := v_next || r.id;
    ELSE
      v_rejected := v_rejected || r.id;
    END IF;
  END LOOP;

  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'このまとまりに、あなたが決められる承認待ちはありません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;

  BEGIN
    IF cardinality(v_next) > 0 THEN
      PERFORM public._notify_paid_leave_pending_many(v_next);
    END IF;
    SELECT * INTO s FROM public.system_settings WHERE id = 1;
    IF FOUND AND s.lineworks_enabled AND s.lineworks_notify_approval_result THEN
      IF cardinality(v_approved) > 0 THEN
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_approved', v_approved[1], v_worker,
          '【有給が承認されました】' || E'\n' || public._paid_leave_range_text(v_approved) || E'\n配置表に入りました。');
      END IF;
      IF cardinality(v_rejected) > 0 THEN
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_rejected', v_rejected[1], v_worker,
          '【有給が却下されました】' || E'\n' || public._paid_leave_range_text(v_rejected)
            || CASE WHEN v_comment IS NOT NULL THEN E'\n理由: ' || left(v_comment, 200) ELSE '' END);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
  END;

  RETURN jsonb_build_object('approved', cardinality(v_approved), 'pending', cardinality(v_next), 'rejected', cardinality(v_rejected));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.decide_paid_leave_group(uuid, text, text, boolean) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.decide_paid_leave_group(uuid, text, text, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_paid_leave_admin_queue()
RETURNS TABLE (
  request_id bigint, worker_id bigint, worker_name text, leave_date date, part text, days numeric,
  source text, step integer, step_count integer, insufficient_balance boolean, reason text,
  available_days numeric, created_at timestamptz, requested_by_name text, group_id uuid, approver_name text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me bigint := public.current_employee_id();
BEGIN
  IF NOT public.is_admin() THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r.id, r.worker_id, w.name, r.leave_date, r.part, r.days, r.source, r.current_step,
         (SELECT count(*)::integer FROM paid_leave_request_steps s2 WHERE s2.request_id = r.id),
         r.insufficient_balance, r.reason,
         public._paid_leave_available(r.worker_id, r.leave_date, r.id),
         r.created_at, r.requested_by_name, r.group_id,
         -- 承認者がいない・退職した段は NULL
         CASE WHEN a.id IS NOT NULL AND NOT public.is_resigned(a.resignation_date::text) THEN btrim(a.name) END
    FROM paid_leave_requests r
    JOIN paid_leave_request_steps s ON s.request_id = r.id AND s.step = r.current_step
    JOIN "Workers" w ON w.id = r.worker_id
    LEFT JOIN "Workers" a ON a.id = s.approver_worker_id
   WHERE r.status = 'pending' AND r.worker_id IS DISTINCT FROM v_me
   ORDER BY r.leave_date, r.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_admin_queue() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_admin_queue() TO authenticated;
