-- =========================================================
-- 有給管理 第 1 段階: 付与と残日数（設計: docs/specs/paid-leave.md §3.1・3.5〜3.8・3.12・3.13、§6 の 1）
--
-- 1. paid_leave_grants: 付与（付与日・日数・有効期限）。記録は消さない
-- 2. paid_leave_adjustments: 手での修正（増減と理由）
-- 3. system_settings.paid_leave_obligation_alert_months: 年 5 日の通知を出し始める月数
-- 4. RPC: 付与の確定・修正、残日数、年 5 日、配置表から数えた有給の日数（移行の案）
--
-- 申請（paid_leave_requests）と消化（paid_leave_usages）は第 2 段階で足す。それまでは使った日数を 0 として数える。
-- 前提: 20261214000000_employee_master.sql（雇用区分・current_employee_id()）
-- =========================================================

-- ---------- 1. paid_leave_grants ----------
CREATE TABLE IF NOT EXISTS public.paid_leave_grants (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  worker_id             bigint NOT NULL REFERENCES public."Workers"(id) ON DELETE RESTRICT,
  grant_date            date   NOT NULL,
  expires_on            date   NOT NULL,
  days                  numeric(4,1) NOT NULL CHECK (days >= 0),
  source                text   NOT NULL CHECK (source IN ('auto', 'manual', 'migration')),
  status                text   NOT NULL CHECK (status IN ('confirmed', 'excluded')),
  basis                 jsonb,
  pre_system_taken_days numeric(4,1) NOT NULL DEFAULT 0 CHECK (pre_system_taken_days >= 0),
  note                  text,
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (worker_id, grant_date),
  CHECK (expires_on >= grant_date),
  CHECK (source = 'migration' OR pre_system_taken_days = 0),
  CHECK (status = 'confirmed' OR NULLIF(btrim(note), '') IS NOT NULL)
);

COMMENT ON TABLE public.paid_leave_grants IS '有給の付与。記録は消さない（docs/specs/paid-leave.md §3.1）。書き込みは RPC だけ';
COMMENT ON COLUMN public.paid_leave_grants.days IS '付与日数。移行（source=migration）は移行時点の残日数';
COMMENT ON COLUMN public.paid_leave_grants.status IS 'confirmed: 確定 / excluded: 付与の案を外した（出勤率 8 割など。note に理由）';
COMMENT ON COLUMN public.paid_leave_grants.pre_system_taken_days IS '使い始める前に、この付与の期間に取った日数（年 5 日の判定用。移行だけ）';

CREATE INDEX IF NOT EXISTS paid_leave_grants_worker_idx ON public.paid_leave_grants (worker_id, grant_date);

-- ---------- 2. paid_leave_adjustments ----------
CREATE TABLE IF NOT EXISTS public.paid_leave_adjustments (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grant_id   bigint NOT NULL REFERENCES public.paid_leave_grants(id) ON DELETE RESTRICT,
  delta_days numeric(4,1) NOT NULL CHECK (delta_days <> 0),
  reason     text   NOT NULL CHECK (btrim(reason) <> ''),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.paid_leave_adjustments IS '有給の手での修正（付与日数は書き換えず、増減を記録で足す。§3.5）';

CREATE INDEX IF NOT EXISTS paid_leave_adjustments_grant_idx ON public.paid_leave_adjustments (grant_id);

-- ---------- 3. 設定 ----------
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS paid_leave_obligation_alert_months integer NOT NULL DEFAULT 3
  CHECK (paid_leave_obligation_alert_months BETWEEN 1 AND 12);

COMMENT ON COLUMN public.system_settings.paid_leave_obligation_alert_months IS
  '年 5 日の取得義務: 期限まで何か月を切って 5 日に届かない人をホームに出すか（§3.12）';

-- ---------- 4. RLS（書き込みは RPC だけ） ----------
ALTER TABLE public.paid_leave_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paid_leave_adjustments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS paid_leave_grants_select ON public.paid_leave_grants;
CREATE POLICY paid_leave_grants_select ON public.paid_leave_grants
  FOR SELECT TO authenticated
  USING (public.is_office_or_admin() OR worker_id = public.current_employee_id());

DROP POLICY IF EXISTS paid_leave_adjustments_select ON public.paid_leave_adjustments;
CREATE POLICY paid_leave_adjustments_select ON public.paid_leave_adjustments
  FOR SELECT TO authenticated
  USING (public.is_office_or_admin() OR EXISTS (
    SELECT 1 FROM public.paid_leave_grants g
     WHERE g.id = grant_id AND g.worker_id = public.current_employee_id()));

REVOKE ALL ON public.paid_leave_grants, public.paid_leave_adjustments FROM anon, authenticated;
GRANT SELECT ON public.paid_leave_grants, public.paid_leave_adjustments TO authenticated;

-- 日本時間の今日
CREATE OR REPLACE FUNCTION public._today_jst()
RETURNS date
LANGUAGE sql STABLE
SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date $$;

-- ---------- 5. 付与を確定する（付与の案の確定・外す・手で追加・移行） ----------
CREATE OR REPLACE FUNCTION public.save_paid_leave_grant(
  p_worker_id bigint,
  p_grant_date date,
  p_days numeric,
  p_source text,
  p_status text DEFAULT 'confirmed',
  p_basis jsonb DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_expires_on date DEFAULT NULL,
  p_pre_system_taken_days numeric DEFAULT 0
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker "Workers"%ROWTYPE;
  v_id bigint;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '有給の付与は事務・管理者だけができます。' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_worker FROM "Workers" WHERE id = p_worker_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '社員が見つかりません。' USING ERRCODE = '22023';
  END IF;
  IF v_worker.subcontractor_id IS NOT NULL THEN
    RAISE EXCEPTION '下請けの作業員には有給を付与できません。' USING ERRCODE = '22023';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('auto', 'manual', 'migration') THEN
    RAISE EXCEPTION '付与の種類が正しくありません。' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_status, 'confirmed') NOT IN ('confirmed', 'excluded') THEN
    RAISE EXCEPTION '付与の状態が正しくありません。' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_status, 'confirmed') = 'excluded' AND NULLIF(btrim(p_note), '') IS NULL THEN
    RAISE EXCEPTION '付与の案を外すときは理由を入れてください。' USING ERRCODE = '22023';
  END IF;
  IF p_expires_on IS NOT NULL AND p_expires_on < p_grant_date THEN
    RAISE EXCEPTION '有効期限は付与日より後にしてください。' USING ERRCODE = '22023';
  END IF;
  IF p_pre_system_taken_days IS NOT NULL AND (p_pre_system_taken_days < 0 OR p_pre_system_taken_days > 40) THEN
    RAISE EXCEPTION '取った日数は 0〜40 日で入れてください。' USING ERRCODE = '22023';
  END IF;
  IF p_grant_date IS NULL OR p_days IS NULL OR p_days < 0 OR p_days > 40 THEN
    RAISE EXCEPTION '付与日と日数（0〜40 日）を入れてください。' USING ERRCODE = '22023';
  END IF;
  IF p_days * 2 <> trunc(p_days * 2) THEN
    RAISE EXCEPTION '日数は 0.5 日単位で入れてください。' USING ERRCODE = '22023';
  END IF;
  IF p_source = 'manual' AND NULLIF(btrim(p_note), '') IS NULL THEN
    RAISE EXCEPTION '手で追加するときは理由を入れてください。' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(p_pre_system_taken_days, 0) <> 0 AND p_source <> 'migration' THEN
    RAISE EXCEPTION '使い始める前に取った日数は、移行のときだけ入れられます。' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM paid_leave_grants WHERE worker_id = p_worker_id AND grant_date = p_grant_date) THEN
    RAISE EXCEPTION 'この社員の % の付与はもう記録されています。直すときは手での修正を使ってください。', p_grant_date
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO paid_leave_grants
    (worker_id, grant_date, expires_on, days, source, status, basis, pre_system_taken_days, note, created_by)
  VALUES
    (p_worker_id, p_grant_date,
     COALESCE(p_expires_on, (p_grant_date + interval '2 years' - interval '1 day')::date),
     p_days, p_source, COALESCE(p_status, 'confirmed'), p_basis,
     COALESCE(p_pre_system_taken_days, 0), NULLIF(btrim(p_note), ''), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_paid_leave_grant(bigint, date, numeric, text, text, jsonb, text, date, numeric) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_paid_leave_grant(bigint, date, numeric, text, text, jsonb, text, date, numeric) TO authenticated;

-- ---------- 6. 手での修正 ----------
CREATE OR REPLACE FUNCTION public.add_paid_leave_adjustment(p_grant_id bigint, p_delta numeric, p_reason text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_grant paid_leave_grants%ROWTYPE;
  v_total numeric;
  v_id bigint;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '有給の修正は事務・管理者だけができます。' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(btrim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION '修正の理由を入れてください。' USING ERRCODE = '22023';
  END IF;
  IF p_delta IS NULL OR p_delta = 0 OR p_delta * 2 <> trunc(p_delta * 2) THEN
    RAISE EXCEPTION '増減は 0.5 日単位で、0 以外を入れてください。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_grant FROM paid_leave_grants WHERE id = p_grant_id FOR UPDATE;
  IF NOT FOUND OR v_grant.status <> 'confirmed' THEN
    RAISE EXCEPTION '確定した付与だけを修正できます。' USING ERRCODE = '22023';
  END IF;

  SELECT v_grant.days + COALESCE(sum(a.delta_days), 0) + p_delta INTO v_total
    FROM paid_leave_adjustments a WHERE a.grant_id = p_grant_id;
  IF v_total < 0 THEN
    RAISE EXCEPTION '修正したあとの付与日数がマイナスになります。' USING ERRCODE = '22023';
  END IF;

  INSERT INTO paid_leave_adjustments (grant_id, delta_days, reason, created_by)
  VALUES (p_grant_id, p_delta, btrim(p_reason), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.add_paid_leave_adjustment(bigint, numeric, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_paid_leave_adjustment(bigint, numeric, text) TO authenticated;

-- ---------- 7. 残日数（§3.6） ----------
-- 確定した付与ごとに 1 行。state:
--   active: 使える / future: 付与日がまだ / expired: 時効で消えた / resigned: 退職で消えた（P1）
-- 使った日数（used_days）は第 2 段階で paid_leave_usages から数える。今は 0。
-- 本人は自分の分だけ（p_worker_id を省くと自分）。事務・管理者は全員（p_worker_id を省くと全員）。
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
         0::numeric,
         (g.days + COALESCE(adj.total, 0))::numeric,
         CASE
           -- 退職日より前に期限が来ていた分は、退職ではなく時効で消えた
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
   WHERE g.status = 'confirmed'
     AND (v_target IS NULL OR g.worker_id = v_target)
   ORDER BY g.worker_id, g.grant_date;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_balances(bigint, date) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_balances(bigint, date) TO authenticated;

-- ---------- 8. 年 5 日の取得義務（§3.7） ----------
-- 10 日以上の付与ごとに、期間 [付与日, 付与日 + 1 年) が p_on を含むものを返す（退職者を除く）。
-- 取得日数は使い始める前の日数 + 承認済みの申請（第 2 段階で足す）。事務・管理者だけ。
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
  SELECT g.worker_id, g.id, g.grant_date,
         (g.grant_date + interval '1 year' - interval '1 day')::date,
         g.days,
         g.pre_system_taken_days::numeric,
         GREATEST(0, 5 - g.pre_system_taken_days)::numeric
    FROM paid_leave_grants g
    JOIN "Workers" w ON w.id = g.worker_id
   WHERE g.status = 'confirmed'
     AND g.days >= 10
     AND g.grant_date <= v_on
     AND v_on < (g.grant_date + interval '1 year')::date
     AND NOT COALESCE(NULLIF(btrim(w.resignation_date::text), '')::date <= v_on, false)
   ORDER BY g.grant_date, g.worker_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_obligations(date) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_obligations(date) TO authenticated;

-- ---------- 9. 配置表から数えた有給の日数（移行の案。L6） ----------
-- その社員の「現場なし」の有給の行（有給 / 有給(午前) / 有給(午後)）を [p_from, p_to] で数える。事務・管理者だけ。
-- 旧来の「【会社】有給」の共通現場に付けた記録は数えない（§8）。
CREATE OR REPLACE FUNCTION public.count_assignment_paid_leave_days(p_worker_id bigint, p_from date, p_to date)
RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_days numeric;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '配置表の有給は事務・管理者だけが数えられます。' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(sum(public._leave_weight(a.title)), 0) INTO v_days
    FROM "Assignments" a
   WHERE a."workerId" = p_worker_id
     AND a."projectId" IS NULL
     AND a.title IN ('有給', '有給(午前)', '有給(午後)')
     AND a.date BETWEEN p_from AND p_to;
  RETURN v_days;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.count_assignment_paid_leave_days(bigint, date, date) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.count_assignment_paid_leave_days(bigint, date, date) TO authenticated;
