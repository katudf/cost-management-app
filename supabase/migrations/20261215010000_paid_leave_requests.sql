-- =========================================================
-- 有給管理 第 2 段階: 申請と承認（設計: docs/specs/paid-leave.md §3.2〜3.4・3.9・3.10、§6 の 2）
--
-- 1. paid_leave_requests / paid_leave_request_steps / paid_leave_usages
-- 2. 使える残り・消化の割り当て（古い付与分から）
-- 3. RPC: request_paid_leave / decide_paid_leave / withdraw_paid_leave / cancel_paid_leave、
--    承認待ちの一覧 get_paid_leave_approval_queue、使える残り get_paid_leave_available
-- 4. 配置表（Assignments）の有給の行と申請の同期（トリガー）。save_worker_day_leave は同じ休みの行を残すように直す
-- 5. 残日数・年 5 日の関数に、消化と承認済みの申請を足す
--
-- 前提: 20261215000000_paid_leave_grants.sql、20261214010000_organization_chart.sql（resolve_approval_chain）
-- 通知（LINE WORKS）は第 3 段階で足す。
-- =========================================================

-- ---------- 1. 表 ----------
CREATE TABLE IF NOT EXISTS public.paid_leave_requests (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  worker_id            bigint NOT NULL REFERENCES public."Workers"(id) ON DELETE RESTRICT,
  leave_date           date   NOT NULL,
  part                 text   NOT NULL CHECK (part IN ('full', 'am', 'pm')),
  days                 numeric(2,1) NOT NULL CHECK (days IN (0.5, 1.0)),
  source               text   NOT NULL CHECK (source IN ('advance', 'daily_report', 'admin')),
  status               text   NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn', 'cancelled')),
  current_step         integer,
  -- 配置表の行。外部キーにしない（行を消したときの同期トリガーより先に SET NULL が走り、結びつきが分からなくなるため）
  assignment_id        bigint,
  insufficient_balance boolean NOT NULL DEFAULT false,
  reason               text,
  cancel_reason        text,
  requested_by         uuid,
  cancelled_by         uuid,
  -- 配置表・日報から行を消したことで取り下げ・取り消しになった（同じ行を入れ直したら元に戻す。元に戻す・切り取り→貼り付け）
  ended_by_removal     boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz,
  CHECK ((part = 'full') = (days = 1.0)),
  CHECK ((status = 'pending') = (current_step IS NOT NULL))
);

COMMENT ON TABLE public.paid_leave_requests IS '有給の申請（docs/specs/paid-leave.md §3.2）。記録は消さない。書き込みは RPC と配置表の同期トリガーだけ';
COMMENT ON COLUMN public.paid_leave_requests.source IS 'advance: 事前の申請 / daily_report: 本人が日報から / admin: 事務・管理者が配置表から本人の代わりに（P3）';
COMMENT ON COLUMN public.paid_leave_requests.insufficient_balance IS '申請したときに使える残りが足りなかった（日報・配置表からの申請だけ。止めずに承認者へ知らせる）';

CREATE UNIQUE INDEX IF NOT EXISTS paid_leave_requests_active_key
  ON public.paid_leave_requests (worker_id, leave_date, part) WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS paid_leave_requests_worker_idx ON public.paid_leave_requests (worker_id, leave_date);
CREATE INDEX IF NOT EXISTS paid_leave_requests_assignment_idx ON public.paid_leave_requests (assignment_id) WHERE assignment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paid_leave_requests_pending_idx ON public.paid_leave_requests (status) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.paid_leave_request_steps (
  request_id           bigint  NOT NULL REFERENCES public.paid_leave_requests(id) ON DELETE CASCADE,
  step                 integer NOT NULL CHECK (step >= 1),
  approver_worker_id   bigint REFERENCES public."Workers"(id) ON DELETE SET NULL,
  decision             text CHECK (decision IN ('approved', 'rejected')),
  decided_by_worker_id bigint,
  decided_by           uuid,
  decided_at           timestamptz,
  comment              text,
  PRIMARY KEY (request_id, step)
);

COMMENT ON TABLE public.paid_leave_request_steps IS '承認の流れ（申請したときに resolve_approval_chain() から最大 2 段を保存。承認者なしは step 1 に NULL）';

CREATE INDEX IF NOT EXISTS paid_leave_request_steps_approver_idx ON public.paid_leave_request_steps (approver_worker_id);

CREATE TABLE IF NOT EXISTS public.paid_leave_usages (
  request_id bigint NOT NULL REFERENCES public.paid_leave_requests(id) ON DELETE CASCADE,
  grant_id   bigint NOT NULL REFERENCES public.paid_leave_grants(id) ON DELETE RESTRICT,
  days       numeric(3,1) NOT NULL CHECK (days > 0),
  PRIMARY KEY (request_id, grant_id)
);

COMMENT ON TABLE public.paid_leave_usages IS '承認した申請をどの付与分から引いたか（古い付与分から。§3.4）';

CREATE INDEX IF NOT EXISTS paid_leave_usages_grant_idx ON public.paid_leave_usages (grant_id);

-- 申請に切り替えた日。これより前の日の有給の行（システムより前の記録）は申請にしない（移行の残日数に含めて入れる）
ALTER TABLE public.system_settings ADD COLUMN IF NOT EXISTS paid_leave_requests_start_on date;
COMMENT ON COLUMN public.system_settings.paid_leave_requests_start_on IS
  '有給の申請を始めた日（このマイグレーションを流した日）。これより前の日の配置表の有給は申請にしない';
UPDATE public.system_settings SET paid_leave_requests_start_on = public._today_jst()
 WHERE id = 1 AND paid_leave_requests_start_on IS NULL;

-- ---------- RLS（書き込みは RPC・トリガーだけ） ----------
ALTER TABLE public.paid_leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paid_leave_request_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paid_leave_usages ENABLE ROW LEVEL SECURITY;

-- 承認者として入っている申請か（RLS から呼ぶ。steps の RLS を通さずに見るため SECURITY DEFINER）
CREATE OR REPLACE FUNCTION public._is_paid_leave_approver(p_request_id bigint)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM paid_leave_request_steps s
     WHERE s.request_id = p_request_id
       AND s.approver_worker_id IS NOT NULL
       AND s.approver_worker_id = public.current_employee_id());
$$;

REVOKE EXECUTE ON FUNCTION public._is_paid_leave_approver(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public._is_paid_leave_approver(bigint) TO authenticated;

DROP POLICY IF EXISTS paid_leave_requests_select ON public.paid_leave_requests;
CREATE POLICY paid_leave_requests_select ON public.paid_leave_requests
  FOR SELECT TO authenticated
  USING (public.is_office_or_admin()
         OR worker_id = public.current_employee_id()
         OR public._is_paid_leave_approver(id));

DROP POLICY IF EXISTS paid_leave_request_steps_select ON public.paid_leave_request_steps;
CREATE POLICY paid_leave_request_steps_select ON public.paid_leave_request_steps
  FOR SELECT TO authenticated
  USING (public.is_office_or_admin()
         OR EXISTS (SELECT 1 FROM public.paid_leave_requests r
                     WHERE r.id = request_id AND r.worker_id = public.current_employee_id())
         OR public._is_paid_leave_approver(request_id));

DROP POLICY IF EXISTS paid_leave_usages_select ON public.paid_leave_usages;
CREATE POLICY paid_leave_usages_select ON public.paid_leave_usages
  FOR SELECT TO authenticated
  USING (public.is_office_or_admin()
         OR EXISTS (SELECT 1 FROM public.paid_leave_requests r
                     WHERE r.id = request_id AND r.worker_id = public.current_employee_id()));

REVOKE ALL ON public.paid_leave_requests, public.paid_leave_request_steps, public.paid_leave_usages FROM anon, authenticated;
GRANT SELECT ON public.paid_leave_requests, public.paid_leave_request_steps, public.paid_leave_usages TO authenticated;

-- ---------- 2. 共通の部品（内部用。どのロールにも EXECUTE を開かない） ----------

-- title ⇔ 時間帯（有給だけ）
CREATE OR REPLACE FUNCTION public._paid_leave_part(p_title text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_title WHEN '有給' THEN 'full' WHEN '有給(午前)' THEN 'am' WHEN '有給(午後)' THEN 'pm' END;
$$;

CREATE OR REPLACE FUNCTION public._paid_leave_title(p_part text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_part WHEN 'full' THEN '有給' WHEN 'am' THEN '有給(午前)' WHEN 'pm' THEN '有給(午後)' END;
$$;

-- 付与分ごとの残り（p_exclude_request の消化を除く）
CREATE OR REPLACE FUNCTION public._paid_leave_grant_remaining(p_grant_id bigint, p_exclude_request bigint DEFAULT NULL)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT g.days
       + COALESCE((SELECT sum(a.delta_days) FROM paid_leave_adjustments a WHERE a.grant_id = g.id), 0)
       - COALESCE((SELECT sum(u.days) FROM paid_leave_usages u
                    WHERE u.grant_id = g.id AND u.request_id IS DISTINCT FROM p_exclude_request), 0)
    FROM paid_leave_grants g WHERE g.id = p_grant_id;
$$;

-- その日に使える残り = その日に有効な付与分の残り − 承認待ちの日数（p_exclude_request を除く。L12）
-- 退職日以後の日は 0（P1）
CREATE OR REPLACE FUNCTION public._paid_leave_available(p_worker_id bigint, p_date date, p_exclude_request bigint DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_resign date;
  v_total numeric;
  v_pending numeric;
BEGIN
  SELECT NULLIF(btrim(w.resignation_date::text), '')::date INTO v_resign FROM "Workers" w WHERE w.id = p_worker_id;
  IF v_resign IS NOT NULL AND p_date >= v_resign THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(sum(public._paid_leave_grant_remaining(g.id)), 0) INTO v_total
    FROM paid_leave_grants g
   WHERE g.worker_id = p_worker_id AND g.status = 'confirmed'
     AND g.grant_date <= p_date AND p_date <= g.expires_on;

  SELECT COALESCE(sum(r.days), 0) INTO v_pending
    FROM paid_leave_requests r
   WHERE r.worker_id = p_worker_id AND r.status = 'pending'
     AND r.id IS DISTINCT FROM p_exclude_request;

  RETURN v_total - v_pending;
END;
$$;

-- 承認した申請を、取得日に有効な付与分の古いもの（期限の早いもの）から割り当てる（L15）。
-- 足りない分は最後の付与分に載せる（残りがマイナスになり、足りないことが見える）。有効な付与分がなければ割り当てない。
CREATE OR REPLACE FUNCTION public._allocate_paid_leave_usage(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req paid_leave_requests%ROWTYPE;
  v_left numeric;
  v_take numeric;
  v_remaining numeric;
  v_last bigint;
  v_grant record;
BEGIN
  SELECT * INTO v_req FROM paid_leave_requests WHERE id = p_request_id;
  DELETE FROM paid_leave_usages WHERE request_id = p_request_id;
  v_left := v_req.days;

  FOR v_grant IN
    SELECT g.id FROM paid_leave_grants g
     WHERE g.worker_id = v_req.worker_id AND g.status = 'confirmed'
       AND g.grant_date <= v_req.leave_date AND v_req.leave_date <= g.expires_on
     ORDER BY g.expires_on, g.grant_date, g.id
     FOR UPDATE
  LOOP
    v_last := v_grant.id;
    EXIT WHEN v_left <= 0;
    v_remaining := public._paid_leave_grant_remaining(v_grant.id, p_request_id);
    v_take := LEAST(v_left, GREATEST(v_remaining, 0));
    IF v_take > 0 THEN
      INSERT INTO paid_leave_usages (request_id, grant_id, days) VALUES (p_request_id, v_grant.id, v_take);
      v_left := v_left - v_take;
    END IF;
  END LOOP;

  IF v_left > 0 AND v_last IS NOT NULL THEN
    INSERT INTO paid_leave_usages (request_id, grant_id, days) VALUES (p_request_id, v_last, v_left)
    ON CONFLICT (request_id, grant_id) DO UPDATE SET days = paid_leave_usages.days + EXCLUDED.days;
  END IF;
END;
$$;

-- 申請を作る（承認の流れを保存して step 1 を承認待ちにする）。呼び出し元が権限と内容を確かめてから呼ぶ。
CREATE OR REPLACE FUNCTION public._create_paid_leave_request(
  p_worker_id bigint, p_date date, p_part text, p_source text, p_reason text,
  p_assignment_id bigint, p_insufficient boolean
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id bigint;
  v_step record;
  v_count integer := 0;
BEGIN
  INSERT INTO paid_leave_requests
    (worker_id, leave_date, part, days, source, status, current_step, assignment_id, insufficient_balance, reason, requested_by)
  VALUES
    (p_worker_id, p_date, p_part, CASE WHEN p_part = 'full' THEN 1.0 ELSE 0.5 END, p_source, 'pending', 1,
     p_assignment_id, COALESCE(p_insufficient, false), NULLIF(btrim(p_reason), ''), auth.uid())
  RETURNING id INTO v_id;

  -- 承認者は組織表から下の 2 段（L4）。ここは DB の中の処理として呼ぶので、resolve_approval_chain の本人確認を通す
  PERFORM set_config('app.resolve_chain_internal', 'on', true);
  FOR v_step IN SELECT c.step, c.approver_worker_id FROM public.resolve_approval_chain(p_worker_id) c
                 ORDER BY c.step LIMIT 2 LOOP
    v_count := v_count + 1;
    INSERT INTO paid_leave_request_steps (request_id, step, approver_worker_id) VALUES (v_id, v_count, v_step.approver_worker_id);
  END LOOP;
  PERFORM set_config('app.resolve_chain_internal', 'off', true);

  IF v_count = 0 THEN
    INSERT INTO paid_leave_request_steps (request_id, step, approver_worker_id) VALUES (v_id, 1, NULL);
  END IF;
  RETURN v_id;
END;
$$;

-- 配置表の有給の行を、同期トリガーを通さずに入れる・消す
CREATE OR REPLACE FUNCTION public._insert_paid_leave_assignment(p_worker_id bigint, p_date date, p_part text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order bigint;
  v_id bigint;
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Assignments" a
     WHERE a."workerId" = p_worker_id AND a.date = p_date AND a."projectId" IS NULL
       AND public._leave_part(a.title) IS NOT NULL
       AND (public._leave_part(a.title) = 'full' OR p_part = 'full' OR public._leave_part(a.title) = p_part)) THEN
    RAISE EXCEPTION '% の配置表には、もう重なる休みが入っています。', p_date USING ERRCODE = '23505';
  END IF;

  SELECT COALESCE(max(a.assignment_order), 0) + 1 INTO v_order
    FROM "Assignments" a WHERE a."workerId" = p_worker_id AND a.date = p_date;

  PERFORM set_config('app.paid_leave_sync', 'off', true);
  INSERT INTO "Assignments" (date, "workerId", "projectId", "projectTaskId", title, assignment_order)
  VALUES (p_date, p_worker_id, NULL, NULL, public._paid_leave_title(p_part), v_order)
  RETURNING id INTO v_id;
  PERFORM set_config('app.paid_leave_sync', 'on', true);
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public._delete_paid_leave_assignment(p_assignment_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_assignment_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.paid_leave_sync', 'off', true);
  DELETE FROM "Assignments" WHERE id = p_assignment_id;
  PERFORM set_config('app.paid_leave_sync', 'on', true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_grant_remaining(bigint, bigint) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public._paid_leave_available(bigint, date, bigint) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public._allocate_paid_leave_usage(bigint) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public._create_paid_leave_request(bigint, date, text, text, text, bigint, boolean) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public._insert_paid_leave_assignment(bigint, date, text) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public._delete_paid_leave_assignment(bigint) FROM anon, authenticated, PUBLIC;

-- resolve_approval_chain: 申請を作る DB の中の処理（_create_paid_leave_request）からは、事務・管理者でなくても他人の流れを引けるようにする
-- （配置表から事務が入れたとき・日報から本人が入れたときは本人確認が通るが、念のため内部の呼び出しを明示する）
CREATE OR REPLACE FUNCTION public.resolve_approval_chain(p_worker_id bigint)
RETURNS TABLE (step integer, department_id bigint, approver_worker_id bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dept   bigint;
  v_parent bigint;
  v_head   bigint;
  v_step   integer := 0;
  v_depth  integer := 0;
  v_seen   bigint[] := ARRAY[]::bigint[];
BEGIN
  IF auth.uid() IS NOT NULL
     AND COALESCE(current_setting('app.resolve_chain_internal', true), '') <> 'on'
     AND NOT public.is_office_or_admin()
     AND p_worker_id IS DISTINCT FROM public.current_employee_id() THEN
    RAISE EXCEPTION '他の社員の承認者は見られません。' USING ERRCODE = '42501';
  END IF;

  SELECT w.department_id INTO v_dept FROM "Workers" w WHERE w.id = p_worker_id;

  WHILE v_dept IS NOT NULL LOOP
    v_depth := v_depth + 1;
    EXIT WHEN v_depth > 50;
    SELECT d.parent_id,
           CASE WHEN h.id IS NOT NULL AND NOT public.is_resigned(h.resignation_date::text) THEN h.id END
      INTO v_parent, v_head
      FROM departments d
      LEFT JOIN "Workers" h ON h.id = d.head_worker_id
     WHERE d.id = v_dept;

    IF v_head IS NOT NULL AND v_head <> p_worker_id AND NOT (v_head = ANY (v_seen)) THEN
      v_step := v_step + 1;
      v_seen := v_seen || v_head;
      step := v_step;
      department_id := v_dept;
      approver_worker_id := v_head;
      RETURN NEXT;
    END IF;

    v_dept := v_parent;
  END LOOP;
END;
$$;

-- ---------- 3. RPC ----------

-- 事前の申請（本人）。使える残りが足りなければ止める（L12）
CREATE OR REPLACE FUNCTION public.request_paid_leave(p_date date, p_part text, p_reason text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker_id bigint := public.current_employee_id();
  v_resign date;
  v_days numeric := CASE WHEN p_part = 'full' THEN 1.0 ELSE 0.5 END;
BEGIN
  IF v_worker_id IS NULL THEN
    RAISE EXCEPTION '有給を申請できるのは社員だけです。' USING ERRCODE = '42501';
  END IF;
  IF p_part IS NULL OR p_part NOT IN ('full', 'am', 'pm') THEN
    RAISE EXCEPTION '終日・午前・午後のどれかを選んでください。' USING ERRCODE = '22023';
  END IF;
  IF p_date IS NULL OR p_date < public._today_jst() THEN
    RAISE EXCEPTION '事前の申請は今日以後の日だけです。過ぎた日の有給は日報から入れてください。' USING ERRCODE = '22023';
  END IF;
  SELECT NULLIF(btrim(w.resignation_date::text), '')::date INTO v_resign FROM "Workers" w WHERE w.id = v_worker_id;
  IF v_resign IS NOT NULL AND p_date >= v_resign THEN
    RAISE EXCEPTION '退職日（%）以後の日は申請できません。', v_resign USING ERRCODE = '22023';
  END IF;

  -- 同じ人の申請を 1 つずつ（残りの判定がすり抜けないように）
  PERFORM pg_advisory_xact_lock(hashtextextended('paid_leave:' || v_worker_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM paid_leave_requests r
     WHERE r.worker_id = v_worker_id AND r.leave_date = p_date AND r.status IN ('pending', 'approved')
       AND (r.part = 'full' OR p_part = 'full' OR r.part = p_part)) THEN
    RAISE EXCEPTION '% にはもう有給の申請があります。', p_date USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Assignments" a
     WHERE a."workerId" = v_worker_id AND a.date = p_date AND a."projectId" IS NULL
       AND public._leave_part(a.title) IS NOT NULL
       AND (public._leave_part(a.title) = 'full' OR p_part = 'full' OR public._leave_part(a.title) = p_part)) THEN
    RAISE EXCEPTION '% の配置表には、もう重なる休みが入っています。', p_date USING ERRCODE = '23505';
  END IF;
  IF public._paid_leave_available(v_worker_id, p_date) < v_days THEN
    RAISE EXCEPTION '有給の残りが足りません（使える残り % 日）。', public._paid_leave_available(v_worker_id, p_date)
      USING ERRCODE = '22023';
  END IF;

  RETURN public._create_paid_leave_request(v_worker_id, p_date, p_part, 'advance', p_reason, NULL, false);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.request_paid_leave(date, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_paid_leave(date, text, text) TO authenticated;

-- 承認・却下。その段の承認者だけ。承認者なし・承認者が退職した段は事務・管理者が代わりに決める（L4）
CREATE OR REPLACE FUNCTION public.decide_paid_leave(p_request_id bigint, p_decision text, p_comment text DEFAULT NULL)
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
  v_assignment bigint;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '承認か却下を選んでください。' USING ERRCODE = '22023';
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
    IF v_me IS NULL OR v_me <> v_step.approver_worker_id THEN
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

REVOKE EXECUTE ON FUNCTION public.decide_paid_leave(bigint, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.decide_paid_leave(bigint, text, text) TO authenticated;

-- 承認待ちの取り下げ（本人）。日報・配置表から入れた有給は配置表の行も消す
CREATE OR REPLACE FUNCTION public.withdraw_paid_leave(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req paid_leave_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_req FROM paid_leave_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.worker_id IS DISTINCT FROM public.current_employee_id() THEN
    RAISE EXCEPTION '自分の申請だけを取り下げられます。' USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION '承認待ちの申請だけを取り下げられます。承認済みは取り消しを使ってください。' USING ERRCODE = '22023';
  END IF;
  UPDATE paid_leave_requests SET status = 'withdrawn', current_step = NULL, decided_at = now() WHERE id = p_request_id;
  PERFORM public._delete_paid_leave_assignment(v_req.assignment_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.withdraw_paid_leave(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.withdraw_paid_leave(bigint) TO authenticated;

-- 承認後の取り消し。本人は取得日より前だけ、事務・管理者はいつでも（L8）
CREATE OR REPLACE FUNCTION public.cancel_paid_leave(p_request_id bigint, p_reason text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req paid_leave_requests%ROWTYPE;
  v_is_office boolean := public.is_office_or_admin();
BEGIN
  SELECT * INTO v_req FROM paid_leave_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '申請が見つかりません。' USING ERRCODE = '22023';
  END IF;
  IF NOT v_is_office THEN
    IF v_req.worker_id IS DISTINCT FROM public.current_employee_id() THEN
      RAISE EXCEPTION '自分の申請だけを取り消せます。' USING ERRCODE = '42501';
    END IF;
    IF v_req.leave_date <= public._today_jst() THEN
      RAISE EXCEPTION '取得日以後の取り消しは、事務・管理者に頼んでください。' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_req.status <> 'approved' THEN
    RAISE EXCEPTION '承認済みの申請だけを取り消せます。' USING ERRCODE = '22023';
  END IF;

  UPDATE paid_leave_requests
     SET status = 'cancelled', cancel_reason = NULLIF(btrim(p_reason), ''), cancelled_by = auth.uid(), decided_at = now()
   WHERE id = p_request_id;
  DELETE FROM paid_leave_usages WHERE request_id = p_request_id;
  PERFORM public._delete_paid_leave_assignment(v_req.assignment_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cancel_paid_leave(bigint, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_paid_leave(bigint, text) TO authenticated;

-- 自分が決める承認待ち（承認者として。事務・管理者には承認者なし・承認者が退職した段も）
CREATE OR REPLACE FUNCTION public.get_paid_leave_approval_queue()
RETURNS TABLE (
  request_id bigint, worker_id bigint, worker_name text, leave_date date, part text, days numeric,
  source text, step integer, step_count integer, insufficient_balance boolean, reason text,
  available_days numeric, created_at timestamptz, proxy boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me bigint := public.current_employee_id();
  v_office boolean := public.is_office_or_admin();
BEGIN
  IF v_me IS NULL AND NOT v_office THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r.id, r.worker_id, w.name, r.leave_date, r.part, r.days, r.source, r.current_step,
         (SELECT count(*)::integer FROM paid_leave_request_steps s2 WHERE s2.request_id = r.id),
         r.insufficient_balance, r.reason,
         public._paid_leave_available(r.worker_id, r.leave_date, r.id),
         r.created_at,
         NOT COALESCE(s.approver_worker_id = v_me AND NOT public.is_resigned(a.resignation_date::text), false)
    FROM paid_leave_requests r
    JOIN paid_leave_request_steps s ON s.request_id = r.id AND s.step = r.current_step
    JOIN "Workers" w ON w.id = r.worker_id
    LEFT JOIN "Workers" a ON a.id = s.approver_worker_id
   WHERE r.status = 'pending'
     AND r.worker_id IS DISTINCT FROM v_me
     AND (
       (s.approver_worker_id = v_me AND NOT public.is_resigned(a.resignation_date::text))
       OR (v_office AND (s.approver_worker_id IS NULL OR public.is_resigned(a.resignation_date::text)))
     )
   ORDER BY r.leave_date, r.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_approval_queue() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_approval_queue() TO authenticated;

-- その日に使える残り（本人は自分だけ。事務・管理者は誰でも）
CREATE OR REPLACE FUNCTION public.get_paid_leave_available(p_date date, p_worker_id bigint DEFAULT NULL)
RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target bigint := COALESCE(p_worker_id, public.current_employee_id());
BEGIN
  IF v_target IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT public.is_office_or_admin() AND v_target IS DISTINCT FROM public.current_employee_id() THEN
    RAISE EXCEPTION '他の社員の有給は見られません。' USING ERRCODE = '42501';
  END IF;
  RETURN public._paid_leave_available(v_target, COALESCE(p_date, public._today_jst()));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_available(date, bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_available(date, bigint) TO authenticated;

-- ---------- 4. 配置表との同期（§3.10） ----------
-- 有給の行が入った → 結びつく申請がなければ承認待ちの申請を作る（日報: daily_report、事務・管理者が他人に: admin）
-- 有給の行が消えた → 承認待ちなら withdrawn、承認済みなら cancelled（本人が取得日以後に消すのは止める）
CREATE OR REPLACE FUNCTION public._paid_leave_on_assignment_added(p_assignment_id bigint, p_worker_id bigint, p_date date, p_part text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing bigint;
  v_other paid_leave_requests%ROWTYPE;
  v_restore paid_leave_requests%ROWTYPE;
  v_source text;
  v_insufficient boolean;
  v_days numeric := CASE WHEN p_part = 'full' THEN 1.0 ELSE 0.5 END;
BEGIN
  IF p_worker_id IS NULL OR p_date IS NULL
     OR NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = p_worker_id AND w.subcontractor_id IS NULL) THEN
    RETURN;
  END IF;
  -- 申請を始めた日より前の行（システムより前の記録）は申請にしない
  IF p_date < (SELECT s.paid_leave_requests_start_on FROM system_settings s WHERE s.id = 1) THEN
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('paid_leave:' || p_worker_id::text, 0));

  -- 同じ日・同じ時間帯の申請があれば結びつける（事前の申請が承認待ちのうちに日報から入れた、など）
  SELECT r.id INTO v_existing FROM paid_leave_requests r
   WHERE r.worker_id = p_worker_id AND r.leave_date = p_date AND r.part = p_part AND r.status IN ('pending', 'approved')
   LIMIT 1;
  IF v_existing IS NOT NULL THEN
    UPDATE paid_leave_requests SET assignment_id = p_assignment_id
     WHERE id = v_existing AND (assignment_id IS NULL OR NOT EXISTS (SELECT 1 FROM "Assignments" WHERE id = assignment_id));
    RETURN;
  END IF;

  -- 時間帯が重なる別の申請（終日と半日）。配置表に行のない承認待ちの事前の申請は、入れた行の方に置き換える（取り下げ）。
  -- それ以外（承認済み・行のある申請）は重ねられないので止める
  FOR v_other IN
    SELECT * FROM paid_leave_requests r
     WHERE r.worker_id = p_worker_id AND r.leave_date = p_date AND r.status IN ('pending', 'approved')
       AND (r.part = 'full' OR p_part = 'full')
     FOR UPDATE
  LOOP
    IF v_other.status = 'pending'
       AND (v_other.assignment_id IS NULL OR NOT EXISTS (SELECT 1 FROM "Assignments" WHERE id = v_other.assignment_id)) THEN
      UPDATE paid_leave_requests
         SET status = 'withdrawn', current_step = NULL, decided_at = now(), assignment_id = NULL,
             cancel_reason = '日報・配置表で別の時間帯の有給を入れたため取り下げ'
       WHERE id = v_other.id;
    ELSE
      RAISE EXCEPTION '% には、もう%の有給（%）があります。先に取り下げるか取り消してください。',
        p_date, CASE v_other.part WHEN 'full' THEN '終日' WHEN 'am' THEN '午前' ELSE '午後' END,
        CASE v_other.status WHEN 'pending' THEN '承認待ち' ELSE '承認済み' END
        USING ERRCODE = '23505';
    END IF;
  END LOOP;

  -- 行を消して取り下げ・取り消しになった申請を、同じ行を入れ直したら元に戻す（配置表の「元に戻す」・切り取り→貼り付け）
  SELECT * INTO v_restore FROM paid_leave_requests r
   WHERE r.worker_id = p_worker_id AND r.leave_date = p_date AND r.part = p_part AND r.ended_by_removal
     AND r.status IN ('withdrawn', 'cancelled')
   ORDER BY r.decided_at DESC NULLS LAST, r.id DESC
   LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    IF v_restore.status = 'cancelled' THEN
      UPDATE paid_leave_requests
         SET status = 'approved', assignment_id = p_assignment_id, ended_by_removal = false,
             cancel_reason = NULL, cancelled_by = NULL
       WHERE id = v_restore.id;
      PERFORM public._allocate_paid_leave_usage(v_restore.id);
    ELSE
      UPDATE paid_leave_requests
         SET status = 'pending', assignment_id = p_assignment_id, ended_by_removal = false, decided_at = NULL,
             current_step = COALESCE((SELECT min(s.step) FROM paid_leave_request_steps s
                                       WHERE s.request_id = v_restore.id AND s.decision IS NULL), 1)
       WHERE id = v_restore.id;
    END IF;
    RETURN;
  END IF;

  v_source := CASE WHEN p_worker_id IS NOT DISTINCT FROM public.current_employee_id() THEN 'daily_report' ELSE 'admin' END;
  v_insufficient := public._paid_leave_available(p_worker_id, p_date) < v_days;
  PERFORM public._create_paid_leave_request(p_worker_id, p_date, p_part, v_source, NULL, p_assignment_id, v_insufficient);
END;
$$;

CREATE OR REPLACE FUNCTION public._paid_leave_on_assignment_removed(p_assignment_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req paid_leave_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_req FROM paid_leave_requests
   WHERE assignment_id = p_assignment_id AND status IN ('pending', 'approved')
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_req.status = 'pending' THEN
    UPDATE paid_leave_requests SET status = 'withdrawn', current_step = NULL, decided_at = now(), assignment_id = NULL,
           ended_by_removal = true
     WHERE id = v_req.id;
  ELSE
    IF NOT public.is_office_or_admin() AND v_req.leave_date <= public._today_jst() THEN
      RAISE EXCEPTION '承認済みの有給（%）は、取得日以後は取り消せません。事務・管理者に頼んでください。', v_req.leave_date
        USING ERRCODE = '42501';
    END IF;
    UPDATE paid_leave_requests
       SET status = 'cancelled', cancelled_by = auth.uid(), decided_at = now(), assignment_id = NULL,
           cancel_reason = COALESCE(cancel_reason, '配置表・日報から消した'), ended_by_removal = true
     WHERE id = v_req.id;
    DELETE FROM paid_leave_usages WHERE request_id = v_req.id;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_on_assignment_added(bigint, bigint, date, text) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public._paid_leave_on_assignment_removed(bigint) FROM anon, authenticated, PUBLIC;

CREATE OR REPLACE FUNCTION public.sync_paid_leave_from_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_part text;
  v_new_part text;
BEGIN
  IF COALESCE(current_setting('app.paid_leave_sync', true), '') = 'off' THEN
    RETURN NULL;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD."projectId" IS NULL THEN
    v_old_part := public._paid_leave_part(OLD.title);
  END IF;
  IF TG_OP IN ('UPDATE', 'INSERT') AND NEW."projectId" IS NULL THEN
    v_new_part := public._paid_leave_part(NEW.title);
  END IF;

  IF TG_OP = 'UPDATE' AND v_old_part IS NOT DISTINCT FROM v_new_part
     AND OLD."workerId" IS NOT DISTINCT FROM NEW."workerId" AND OLD.date IS NOT DISTINCT FROM NEW.date THEN
    RETURN NULL;
  END IF;

  IF v_old_part IS NOT NULL THEN
    PERFORM public._paid_leave_on_assignment_removed(OLD.id);
  END IF;
  IF v_new_part IS NOT NULL THEN
    PERFORM public._paid_leave_on_assignment_added(NEW.id, NEW."workerId", NEW.date, v_new_part);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.sync_paid_leave_from_assignment() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_sync_paid_leave_from_assignment ON public."Assignments";
CREATE TRIGGER trg_sync_paid_leave_from_assignment
  AFTER INSERT OR DELETE OR UPDATE OF title, date, "workerId", "projectId" ON public."Assignments"
  FOR EACH ROW EXECUTE FUNCTION public.sync_paid_leave_from_assignment();

-- save_worker_day_leave: 同じ内容の再保存で申請を作り直さないよう、残す休み（種別と振替元が同じ）の行は消さない（§3.10）
CREATE OR REPLACE FUNCTION public.save_worker_day_leave(
  p_worker_id bigint, p_worker_name text, p_date date, p_entries jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
  v_entries jsonb := COALESCE(p_entries, '[]'::jsonb);
  v_entry jsonb;
  v_title text;
  v_part text;
  v_sub date;
  v_parts text[] := ARRAY[]::text[];
  v_keep bigint[] := ARRAY[]::bigint[];
  v_kept bigint;
  v_used numeric;
  v_new numeric;
  v_order bigint;
  v_result jsonb;
BEGIN
  IF NOT (public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false)) THEN
    RAISE EXCEPTION '休みを登録する権限がありません。' USING ERRCODE = '42501';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_worker_id, p_worker_name) e;
  IF v_worker_id IS NULL OR v_worker IS NULL OR p_date IS NULL OR jsonb_typeof(v_entries) <> 'array' THEN
    RAISE EXCEPTION '休みの登録内容が不正です。' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_declared_worker(v_worker_id, v_worker) THEN
    RAISE EXCEPTION '作業員の ID と名前が一致しません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = v_worker_id AND w.subcontractor_id IS NULL) THEN
    RAISE EXCEPTION '作業員が見つかりません。' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));

  FOR v_entry IN SELECT * FROM jsonb_array_elements(v_entries) LOOP
    v_title := v_entry->>'title';
    v_part := public._leave_part(v_title);
    IF v_part IS NULL THEN
      RAISE EXCEPTION '休みの種別が不正です（%）。', COALESCE(v_title, '空') USING ERRCODE = '22023';
    END IF;
    IF v_part = ANY(v_parts) OR (v_part = 'full' AND cardinality(v_parts) > 0) OR 'full' = ANY(v_parts) THEN
      RAISE EXCEPTION '1日の休みは「終日」1つか、「午前」「午後」それぞれ1つまでです。' USING ERRCODE = '22023';
    END IF;
    v_parts := v_parts || v_part;
  END LOOP;

  -- 残す行: 種別と振替元が入力と同じ行（それぞれ 1 行まで）
  FOR v_entry IN SELECT * FROM jsonb_array_elements(v_entries) LOOP
    v_title := v_entry->>'title';
    v_sub := NULLIF(v_entry->>'substitute_for_date', '')::date;
    SELECT a.id INTO v_kept FROM "Assignments" a
     WHERE a."workerId" = v_worker_id AND a.date = p_date AND a."projectId" IS NULL
       AND a.title = v_title AND a.substitute_for_date IS NOT DISTINCT FROM v_sub
       AND NOT (a.id = ANY (v_keep))
     ORDER BY a.id LIMIT 1;
    IF v_kept IS NOT NULL THEN
      v_keep := v_keep || v_kept;
    END IF;
  END LOOP;

  -- 残さない有給・振休を消す（振替元の使用量は、消したあとの行で数える）
  DELETE FROM "Assignments" a
   WHERE a."workerId" = v_worker_id AND a.date = p_date
     AND a."projectId" IS NULL AND public._leave_weight(a.title) IS NOT NULL
     AND NOT (a.id = ANY (v_keep));

  FOR v_entry IN SELECT * FROM jsonb_array_elements(v_entries) LOOP
    v_title := v_entry->>'title';
    v_sub := NULLIF(v_entry->>'substitute_for_date', '')::date;

    -- 残した行と同じ内容なら入れ直さない
    IF EXISTS (SELECT 1 FROM "Assignments" a
                WHERE a.id = ANY (v_keep) AND a.title = v_title AND a.substitute_for_date IS NOT DISTINCT FROM v_sub) THEN
      CONTINUE;
    END IF;

    IF v_title LIKE '振休%' THEN
      IF v_sub IS NULL THEN
        RAISE EXCEPTION '振休は振替元（休日に出勤した日）を選んでください。' USING ERRCODE = '22023';
      END IF;
      IF v_sub = p_date THEN
        RAISE EXCEPTION '振替元に休みを取る日と同じ日は選べません。' USING ERRCODE = '22023';
      END IF;
      IF NOT public._is_non_working_day(v_sub) THEN
        RAISE EXCEPTION '振替元（%）は休業日ではありません。', v_sub USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM "TaskRecords" tr WHERE tr.worker_name = v_worker AND tr.date = v_sub) THEN
        RAISE EXCEPTION '振替元（%）に日報がありません。', v_sub USING ERRCODE = '22023';
      END IF;

      SELECT COALESCE(sum(public._leave_weight(a.title)), 0) INTO v_used
        FROM "Assignments" a
       WHERE a."workerId" = v_worker_id AND a.substitute_for_date = v_sub;
      v_new := public._leave_weight(v_title);
      IF v_used + v_new > 1.0 THEN
        RAISE EXCEPTION '振替元（%）は使える日数を超えています（1日分まで）。', v_sub USING ERRCODE = '22023';
      END IF;
    ELSE
      v_sub := NULL;
    END IF;

    SELECT COALESCE(max(a.assignment_order), 0) + 1 INTO v_order
      FROM "Assignments" a
     WHERE a."workerId" = v_worker_id AND a.date = p_date;

    INSERT INTO "Assignments" (date, "workerId", "projectId", "projectTaskId", title, assignment_order, substitute_for_date)
    VALUES (p_date, v_worker_id, NULL, NULL, v_title, v_order, v_sub);
  END LOOP;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', a.id, 'title', a.title, 'substitute_for_date', a.substitute_for_date,
           'assignment_order', a.assignment_order
         ) ORDER BY a.assignment_order), '[]'::jsonb)
    INTO v_result
    FROM "Assignments" a
   WHERE a."workerId" = v_worker_id AND a.date = p_date
     AND a."projectId" IS NULL AND public._leave_weight(a.title) IS NOT NULL;
  RETURN v_result;
END;
$$;

-- ---------- 5. 残日数・年 5 日に消化と承認済みの申請を足す ----------
CREATE OR REPLACE FUNCTION public.get_paid_leave_balances(p_worker_id bigint DEFAULT NULL, p_on date DEFAULT NULL)
RETURNS TABLE (
  grant_id bigint, worker_id bigint, grant_date date, expires_on date,
  granted_days numeric, adjusted_days numeric, used_days numeric, remaining_days numeric, state text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_on date := COALESCE(p_on, public._today_jst());
  v_target bigint := p_worker_id;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    IF v_target IS NULL THEN
      v_target := public.current_employee_id();
    END IF;
    IF v_target IS NULL OR v_target IS DISTINCT FROM public.current_employee_id() THEN
      RAISE EXCEPTION '他の社員の有給は見られません。' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT g.id, g.worker_id, g.grant_date, g.expires_on,
         g.days,
         COALESCE(adj.total, 0)::numeric,
         COALESCE(used.total, 0)::numeric,
         (g.days + COALESCE(adj.total, 0) - COALESCE(used.total, 0))::numeric,
         CASE
           WHEN g.expires_on < LEAST(v_on, COALESCE(NULLIF(btrim(w.resignation_date::text), '')::date, v_on)) THEN 'expired'
           WHEN NULLIF(btrim(w.resignation_date::text), '')::date <= v_on THEN 'resigned'
           WHEN g.grant_date > v_on THEN 'future'
           ELSE 'active'
         END
    FROM paid_leave_grants g
    JOIN "Workers" w ON w.id = g.worker_id
    LEFT JOIN LATERAL (
      SELECT sum(a.delta_days) AS total FROM paid_leave_adjustments a WHERE a.grant_id = g.id
    ) adj ON true
    LEFT JOIN LATERAL (
      SELECT sum(u.days) AS total FROM paid_leave_usages u WHERE u.grant_id = g.id
    ) used ON true
   WHERE g.status = 'confirmed'
     AND (v_target IS NULL OR g.worker_id = v_target)
   ORDER BY g.worker_id, g.grant_date;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_paid_leave_obligations(p_on date DEFAULT NULL)
RETURNS TABLE (
  worker_id bigint, grant_id bigint, grant_date date, deadline date,
  granted_days numeric, taken_days numeric, shortfall_days numeric
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_on date := COALESCE(p_on, public._today_jst());
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '年 5 日の取得状況は事務・管理者だけが見られます。' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT t.worker_id, t.id, t.grant_date, t.deadline, t.days, t.taken, GREATEST(0, 5 - t.taken)::numeric
    FROM (
      SELECT g.worker_id, g.id, g.grant_date,
             (g.grant_date + interval '1 year' - interval '1 day')::date AS deadline,
             g.days,
             (g.pre_system_taken_days + COALESCE((
               SELECT sum(r.days) FROM paid_leave_requests r
                WHERE r.worker_id = g.worker_id AND r.status = 'approved'
                  AND r.leave_date >= g.grant_date AND r.leave_date < (g.grant_date + interval '1 year')::date
             ), 0))::numeric AS taken
        FROM paid_leave_grants g
        JOIN "Workers" w ON w.id = g.worker_id
       WHERE g.status = 'confirmed'
         AND g.days >= 10
         AND g.grant_date <= v_on
         AND v_on < (g.grant_date + interval '1 year')::date
         AND NOT COALESCE(NULLIF(btrim(w.resignation_date::text), '')::date <= v_on, false)
    ) t
   ORDER BY t.grant_date, t.worker_id;
END;
$$;
