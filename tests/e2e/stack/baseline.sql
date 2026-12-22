-- E2E テスト用の DB の土台（自動生成。手で直さない）。作り直す手順は docs/e2e.md
-- 本番の public スキーマの構造だけ（データなし）を書き出したもの。最初のマイグレーションが空で、
-- supabase/migrations だけでは DB をゼロから作れないため、ここから始めて新しいマイグレーションを重ねる。
-- LINE WORKS の送信先（_lineworks_dispatch_url）は、テストから本番へ通知が飛ばないよう無効な宛先に置き換えてある。
-- baseline-version: 20261227000000

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE SCHEMA IF NOT EXISTS "public";

ALTER SCHEMA "public" OWNER TO "pg_database_owner";

COMMENT ON SCHEMA "public" IS 'standard public schema';

CREATE OR REPLACE FUNCTION "public"."_active_worker_id_by_name"("p_name" "text") RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT id FROM public."Workers"
   WHERE btrim(name) = btrim(p_name) AND resignation_date IS NULL
   ORDER BY id LIMIT 1;
$$;

ALTER FUNCTION "public"."_active_worker_id_by_name"("p_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_allocate_paid_leave_usage"("p_request_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_allocate_paid_leave_usage"("p_request_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_approver_name"("p_declared_name" "text") RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT CASE
    WHEN public.is_office_or_admin() THEN
      -- 担当者兼作業員は作業員としての名前で残す（職長として自分の申請を承認したときに「本人の承認」と判定できるように）
      COALESCE((SELECT NULLIF(btrim(w.name), '') FROM "Workers" w WHERE w.id = public.current_worker_id()),
               (SELECT NULLIF(btrim(name), '') FROM office_staff WHERE auth_user_id = auth.uid() LIMIT 1),
               NULLIF(btrim(p_declared_name), ''))
    ELSE (SELECT e.worker_name FROM public._effective_worker(NULL, p_declared_name) e)
  END;
$$;

ALTER FUNCTION "public"."_approver_name"("p_declared_name" "text") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";

CREATE TABLE IF NOT EXISTS "public"."office_staff" (
    "id" integer NOT NULL,
    "name" "text" NOT NULL,
    "role" "text" DEFAULT 'office'::"text",
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()),
    "auth_user_id" "uuid",
    "is_approver" boolean DEFAULT false NOT NULL,
    "lineworks_user_id" "text",
    "worker_id" bigint,
    CONSTRAINT "office_staff_role_check" CHECK (("role" = ANY (ARRAY['admin'::"text", 'system_admin'::"text", 'office'::"text", 'viewer'::"text"]))),
    CONSTRAINT "office_staff_worker_id_role_check" CHECK ((("worker_id" IS NULL) OR ("role" IS NULL) OR ("role" <> ALL (ARRAY['worker'::"text", 'system_admin'::"text"]))))
);

ALTER TABLE "public"."office_staff" OWNER TO "postgres";

COMMENT ON COLUMN "public"."office_staff"."worker_id" IS 'この担当者がどの社員（Workers）か。共有アカウント（role=worker）と管理用アカウント（system_admin）は NULL';

CREATE OR REPLACE FUNCTION "public"."_assert_staff_linkable"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean DEFAULT false) RETURNS "public"."office_staff"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller_role text;
  v_staff office_staff%ROWTYPE;
  v_email text;
BEGIN
  IF p_lock THEN
    SELECT * INTO v_staff FROM office_staff WHERE id = p_staff_id FOR UPDATE;
  ELSE
    SELECT * INTO v_staff FROM office_staff WHERE id = p_staff_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の担当者が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  IF v_staff.role IS NULL OR v_staff.role NOT IN ('office', 'admin', 'system_admin') THEN
    RAISE EXCEPTION '共有アカウント・閲覧用アカウントは作業員に紐付けられません。' USING ERRCODE = '42501';
  END IF;
  SELECT role INTO v_caller_role FROM office_staff WHERE auth_user_id = p_caller;
  IF v_staff.role IN ('admin', 'system_admin') AND v_caller_role IS DISTINCT FROM 'system_admin' THEN
    RAISE EXCEPTION '管理者・システム管理者のログインは、システム管理者だけが紐付けられます。' USING ERRCODE = '42501';
  END IF;
  SELECT email INTO v_email FROM auth.users WHERE id = v_staff.auth_user_id;
  IF v_staff.auth_user_id IS NULL OR public.login_id_from_email(v_email) IS NULL THEN
    RAISE EXCEPTION 'この担当者にはまだログインIDがありません。' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM "Workers" WHERE auth_user_id = v_staff.auth_user_id) THEN
    RAISE EXCEPTION 'この担当者のログインは、既に別の作業員に紐付いています。' USING ERRCODE = '23505';
  END IF;
  RETURN v_staff;
END;
$$;

ALTER FUNCTION "public"."_assert_staff_linkable"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean) OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."Workers" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "name" "text",
    "order" bigint,
    "birthDate" "date",
    "hireDate" "date",
    "address" "text",
    "contactInfo" "text",
    "cpdsNumber" "text",
    "kana" "text",
    "display_order" bigint,
    "resignation_date" "date",
    "stamp_url" "text",
    "worker_type" "text" DEFAULT '作業員'::"text" NOT NULL,
    "lineworks_user_id" "text",
    "show_in_assignment" boolean DEFAULT true NOT NULL,
    "auth_user_id" "uuid",
    "subcontractor_id" bigint,
    "employment_type" "text",
    "weekly_work_days" numeric(2,1),
    "weekly_work_hours" numeric(4,1),
    "paid_leave_eligible" boolean DEFAULT true NOT NULL,
    "on_leave_of_absence" boolean DEFAULT false NOT NULL,
    "department_id" bigint,
    "exclude_from_daily_report" boolean DEFAULT false NOT NULL,
    CONSTRAINT "workers_department_subcontractor_check" CHECK ((("subcontractor_id" IS NULL) OR ("department_id" IS NULL))),
    CONSTRAINT "workers_employment_type_check" CHECK ((("employment_type" IS NULL) OR ("employment_type" = ANY (ARRAY['regular'::"text", 'part_time'::"text", 'officer'::"text"])))),
    CONSTRAINT "workers_employment_type_subcontractor_check" CHECK ((("subcontractor_id" IS NULL) OR ("employment_type" IS NULL))),
    CONSTRAINT "workers_part_time_weekly_days_check" CHECK ((("employment_type" IS DISTINCT FROM 'part_time'::"text") OR ("weekly_work_days" IS NOT NULL))),
    CONSTRAINT "workers_weekly_work_days_range_check" CHECK ((("weekly_work_days" IS NULL) OR (("weekly_work_days" > (0)::numeric) AND ("weekly_work_days" <= (7)::numeric)))),
    CONSTRAINT "workers_weekly_work_hours_range_check" CHECK ((("weekly_work_hours" IS NULL) OR (("weekly_work_hours" > (0)::numeric) AND ("weekly_work_hours" <= (168)::numeric)))),
    CONSTRAINT "workers_worker_type_check" CHECK (("worker_type" = ANY (ARRAY['作業員'::"text", '管理'::"text", '事務'::"text"])))
);

ALTER TABLE "public"."Workers" OWNER TO "postgres";

COMMENT ON TABLE "public"."Workers" IS '作業員';

COMMENT ON COLUMN "public"."Workers"."lineworks_user_id" IS 'LINE WORKS のユーザーIDまたはメールアドレス。Bot通知の宛先解決に使用する。未設定の作業員は通知対象外。';

COMMENT ON COLUMN "public"."Workers"."employment_type" IS '雇用区分: regular（正社員）/ part_time（パート・アルバイト）/ officer（役員）。下請けの作業員は NULL。src/utils/constants.js の EMPLOYMENT_TYPE と同じ値';

COMMENT ON COLUMN "public"."Workers"."weekly_work_days" IS '週の所定労働日数（有給の比例付与に使う）';

COMMENT ON COLUMN "public"."Workers"."weekly_work_hours" IS '週の所定労働時間（30 時間以上なら正社員と同じ付与）';

COMMENT ON COLUMN "public"."Workers"."paid_leave_eligible" IS '有給の対象か。役員は画面で既定 false にする（会社の決まりで付与するなら true）';

COMMENT ON COLUMN "public"."Workers"."on_leave_of_absence" IS '休職中（育休・私傷病などを含む）。有給の付与の案に印を出すためだけに使う';

COMMENT ON COLUMN "public"."Workers"."department_id" IS '所属部署（1 人 1 部署）。部署長もその部署に所属させる。下請けの作業員は NULL';

COMMENT ON COLUMN "public"."Workers"."exclude_from_daily_report" IS '日報を出さない人（役員など）。true なら日報出力の一覧と日報の未提出者一覧に出さない';

CREATE OR REPLACE FUNCTION "public"."_assert_worker_mergeable"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean DEFAULT false) RETURNS "public"."Workers"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
BEGIN
  v_target := public.assert_can_manage_worker_login(p_caller, p_worker_id, p_lock);
  IF v_target.auth_user_id IS NULL THEN
    RAISE EXCEPTION 'この作業員にはログインがありません。「担当者のIDを紐付ける」を使ってください。' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM office_staff WHERE auth_user_id = v_target.auth_user_id) THEN
    RAISE EXCEPTION 'この作業員のログインは、既に担当者と共有しています。' USING ERRCODE = '23505';
  END IF;
  IF NULLIF(btrim(v_target.resignation_date::text), '') IS NOT NULL THEN
    RAISE EXCEPTION '退職日のある作業員は統合できません。' USING ERRCODE = '22023';
  END IF;
  RETURN v_target;
END;
$$;

ALTER FUNCTION "public"."_assert_worker_mergeable"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_break_overlap_minutes"("p_worker" "text", "p_date" "date", "p_from" numeric, "p_to" numeric) RETURNS numeric
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_starts numeric[] := ARRAY[600, 720, 900];
  v_standard numeric[];
  v_saved jsonb;
  v_duration numeric;
  v_total numeric := 0;
  i integer;
BEGIN
  IF p_to <= p_from THEN
    RETURN 0;
  END IF;
  v_standard := CASE WHEN EXTRACT(MONTH FROM p_date) IN (12, 1, 2)
                     THEN ARRAY[15, 60, 15]::numeric[] ELSE ARRAY[30, 60, 30]::numeric[] END;
  SELECT break_durations INTO v_saved
    FROM public."WorkerDailyBreakSettings" WHERE worker_name = p_worker AND date = p_date;

  FOR i IN 1..3 LOOP
    v_duration := v_standard[i];
    IF jsonb_typeof(v_saved) = 'array' AND jsonb_array_length(v_saved) = 3
       AND jsonb_typeof(v_saved->(i - 1)) = 'number' THEN
      v_duration := LEAST(v_standard[i], GREATEST(0, (v_saved->>(i - 1))::numeric));
    END IF;
    v_total := v_total + GREATEST(0, LEAST(p_to, v_starts[i] + v_duration) - GREATEST(p_from, v_starts[i]));
  END LOOP;
  RETURN v_total;
END;
$$;

ALTER FUNCTION "public"."_break_overlap_minutes"("p_worker" "text", "p_date" "date", "p_from" numeric, "p_to" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_calc_early_overtime_hours"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric) RETURNS numeric
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT CASE
    WHEN p_start IS NULL OR p_end IS NULL OR p_start = p_end
      OR p_start >= time '08:00' OR COALESCE(p_overtime, 0) <= 0 THEN 0
    ELSE LEAST(
      p_overtime,
      round((
        LEAST(
          CASE WHEN p_end > p_start
               THEN EXTRACT(EPOCH FROM p_end) / 60
               ELSE EXTRACT(EPOCH FROM p_end) / 60 + 1440 END,
          480
        ) - EXTRACT(EPOCH FROM p_start) / 60
      )::numeric / 60, 2)
    )
  END;
$$;

ALTER FUNCTION "public"."_calc_early_overtime_hours"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_calc_early_split"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric, "p_date" "date", "p_project_id" bigint, OUT "early_ok" numeric, OUT "early_unapproved" numeric) RETURNS "record"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_before8 numeric := public._calc_early_overtime_hours(p_start, p_end, p_overtime);
  v_allowed time;
  v_end_min numeric;
  v_from numeric;
BEGIN
  early_ok := v_before8;
  early_unapproved := 0;
  IF v_before8 <= 0 OR NOT public._early_rule_active(p_date) THEN
    RETURN;  -- 早出が無いか、適用開始日より前（今の扱い: すべて承認不要）
  END IF;

  SELECT work_start_allowed_time INTO v_allowed FROM public."Projects" WHERE id = p_project_id;
  IF v_allowed IS NULL THEN
    early_ok := 0;
    early_unapproved := v_before8;
    RETURN;
  END IF;

  -- 作業開始可能時刻から 08:00 までの分だけが承認不要
  v_end_min := CASE WHEN p_end > p_start THEN public._time_minutes(p_end)
                    ELSE public._time_minutes(p_end) + 1440 END;
  v_from := GREATEST(public._time_minutes(p_start), public._time_minutes(v_allowed));
  early_ok := LEAST(v_before8, GREATEST(0, round((LEAST(v_end_min, 480) - v_from) / 60, 2)));
  early_unapproved := v_before8 - early_ok;
END;
$$;

ALTER FUNCTION "public"."_calc_early_split"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric, "p_date" "date", "p_project_id" bigint, OUT "early_ok" numeric, OUT "early_unapproved" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_copy_hourly_wage_to_cost_settings"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.cost_settings SET hourly_wage = NEW.hourly_wage, updated_at = now() WHERE id = 1;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_copy_hourly_wage_to_cost_settings"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_create_paid_leave_request"("p_worker_id" bigint, "p_date" "date", "p_part" "text", "p_source" "text", "p_reason" "text", "p_assignment_id" bigint, "p_insufficient" boolean) RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_create_paid_leave_request"("p_worker_id" bigint, "p_date" "date", "p_part" "text", "p_source" "text", "p_reason" "text", "p_assignment_id" bigint, "p_insufficient" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_delete_paid_leave_assignment"("p_assignment_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_delete_paid_leave_assignment"("p_assignment_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_early_rule_active"("p_date" "date") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT p_date IS NOT NULL AND COALESCE(p_date >= public._early_rule_start_date(), false);
$$;

ALTER FUNCTION "public"."_early_rule_active"("p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_early_rule_start_date"() RETURNS "date"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT early_rule_start_date FROM public.system_settings WHERE id = 1;
$$;

ALTER FUNCTION "public"."_early_rule_start_date"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_effective_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") RETURNS "record"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF public.is_personal_worker() THEN
    SELECT w.id, NULLIF(btrim(w.name), '') INTO worker_id, worker_name
      FROM "Workers" w WHERE w.id = public.current_worker_id();
  ELSIF public.is_office_or_admin() THEN
    worker_id := p_worker_id;
    worker_name := NULLIF(btrim(p_worker_name), '');
  ELSE
    worker_id := NULL;
    worker_name := NULL;
  END IF;
END;
$$;

ALTER FUNCTION "public"."_effective_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_enqueue_cert_expiry_digest"("p_today" "date" DEFAULT (("now"() AT TIME ZONE 'Asia/Tokyo'::"text"))::"date", "p_days" integer DEFAULT 60) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  v_month bigint := to_char(p_today, 'YYYYMM')::bigint;
  v_expired integer := 0;
  v_soon integer := 0;
  v_total integer := 0;
  v_shown integer := 0;
  v_head text;
  v_tail text := E'\n管理者画面の「設定」→「資格管理」から確認・更新してください。';
  v_body text := '';
  v_line text;
  v_more text;
  v_message text;
  v_count integer;
  r record;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_cert_expiry THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT btrim(w.name) AS worker_name,
           coalesce(nullif(btrim(c.name), ''), '（名称なし）') AS cert_name,
           e.expiry,
           e.expiry - p_today AS days_left
      FROM public."WorkerCertifications" c
      JOIN public."Workers" w ON w.id = c."workerId"
      CROSS JOIN LATERAL (SELECT public._try_parse_date(c."expiryDate"::text) AS expiry) e
     WHERE w.subcontractor_id IS NULL
       AND nullif(btrim(coalesce(w.name, '')), '') IS NOT NULL
       AND NOT coalesce(public._try_parse_date(w.resignation_date::text) <= p_today, false)
       AND e.expiry IS NOT NULL
       AND e.expiry <= p_today + p_days
     ORDER BY e.expiry, btrim(w.name), c.id
  LOOP
    v_total := v_total + 1;
    IF r.days_left < 0 THEN v_expired := v_expired + 1; ELSE v_soon := v_soon + 1; END IF;

    v_line := E'\n・' || left(r.worker_name, 30) || ' ' || left(r.cert_name, 40) || ' '
      || to_char(r.expiry, 'YYYY/MM/DD')
      || CASE WHEN r.days_left < 0 THEN '（期限切れ）'
              WHEN r.days_left = 0 THEN '（今日まで）'
              ELSE '（あと ' || r.days_left || ' 日）' END;
    -- 見出し・「ほか N 件」・結びの分を残して 800 文字に収める
    IF v_shown = v_total - 1 AND length(v_body || v_line) <= 560 THEN
      v_body := v_body || v_line;
      v_shown := v_shown + 1;
    END IF;
  END LOOP;

  IF v_total = 0 THEN
    RETURN 0;
  END IF;

  v_head := '【資格の期限のお知らせ】'
    || E'\n' || concat_ws('・',
         CASE WHEN v_expired > 0 THEN '期限切れ ' || v_expired || ' 件' END,
         CASE WHEN v_soon > 0 THEN p_days || ' 日以内に期限 ' || v_soon || ' 件' END);
  v_more := CASE WHEN v_total > v_shown THEN E'\nほか ' || (v_total - v_shown) || ' 件' ELSE '' END;
  v_message := left(v_head || v_body || v_more || v_tail, 800);

  INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message)
  SELECT 'cert_expiry', 'WorkerCertifications', v_month, 'staff', st.id, v_message
    FROM public.office_staff st
   WHERE st.role IN ('admin', 'office')
     AND (nullif(btrim(coalesce(st.lineworks_user_id, '')), '') IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM public."Workers" lw
             WHERE st.auth_user_id IS NOT NULL
               AND lw.auth_user_id = st.auth_user_id
               AND lw.resignation_date IS NULL
               AND nullif(btrim(coalesce(lw.lineworks_user_id, '')), '') IS NOT NULL))
     AND NOT EXISTS (
       SELECT 1 FROM public.notification_outbox o
        WHERE o.kind = 'cert_expiry' AND o.source_id = v_month
          AND o.recipient_type = 'staff' AND o.recipient_id = st.id)
   ORDER BY st.id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION "public"."_enqueue_cert_expiry_digest"("p_today" "date", "p_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_enqueue_notification"("p_kind" "text", "p_source_table" "text", "p_source_id" bigint, "p_recipient_type" "text", "p_recipient_id" bigint, "p_message" "text") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message)
  VALUES (p_kind, p_source_table, p_source_id, p_recipient_type, p_recipient_id, left(p_message, 800));
$$;

ALTER FUNCTION "public"."_enqueue_notification"("p_kind" "text", "p_source_table" "text", "p_source_id" bigint, "p_recipient_type" "text", "p_recipient_id" bigint, "p_message" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_enqueue_paid_leave_reminders"("p_today" "date" DEFAULT (("now"() AT TIME ZONE 'Asia/Tokyo'::"text"))::"date") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  r record;
  v_approver bigint;
  v_ids bigint[];
  v_message text;
  v_count integer := 0;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT q.id, q.worker_id, q.leave_date, q.part, q.group_id, btrim(w.name) AS name
      FROM public.paid_leave_requests q JOIN public."Workers" w ON w.id = q.worker_id
     WHERE q.status = 'pending' AND q.leave_date = p_today + 1
       AND (q.group_id IS NULL
            OR q.id = (SELECT g.id FROM public.paid_leave_requests g
                        WHERE g.group_id = q.group_id AND g.status = 'pending'
                        ORDER BY g.leave_date, g.id LIMIT 1))
       AND NOT public._paid_leave_was_notified('paid_leave_reminder', q.id)
     ORDER BY q.id
  LOOP
    v_approver := public._paid_leave_current_approver(r.id);
    IF r.group_id IS NULL THEN
      v_message := '【明日の有給がまだ承認待ちです】' || E'\n' || coalesce(r.name, '') || ' ' || public._paid_leave_when(r.leave_date, r.part);
    ELSE
      SELECT array_agg(g.id ORDER BY g.leave_date, g.id) INTO v_ids
        FROM public.paid_leave_requests g WHERE g.group_id = r.group_id AND g.status = 'pending';
      v_message := '【明日からの有給がまだ承認待ちです】' || E'\n' || coalesce(r.name, '') || ' ' || public._paid_leave_range_text(v_ids);
    END IF;
    IF v_approver IS NOT NULL THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_reminder', r.id, v_approver,
        v_message || E'\n「休み」の画面から承認してください。');
    END IF;
    PERFORM public._enqueue_paid_leave_to_office('paid_leave_reminder', r.id,
      v_message || CASE WHEN v_approver IS NULL THEN E'\n承認者がいないため、管理者画面の「従業員」→「有給」→「申請」から決めてください。'
                        ELSE E'\n承認者に確認してください。' END,
      r.worker_id);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

ALTER FUNCTION "public"."_enqueue_paid_leave_reminders"("p_today" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_enqueue_paid_leave_to_office"("p_kind" "text", "p_request_id" bigint, "p_message" "text", "p_except_worker" bigint DEFAULT NULL::bigint) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message)
  SELECT p_kind, 'paid_leave_requests', p_request_id, 'staff', st.id, left(p_message, 800)
    FROM public.office_staff st
   WHERE st.role IN ('admin', 'office')
     AND NOT EXISTS (SELECT 1 FROM public."Workers" me
                      WHERE me.id = p_except_worker AND st.auth_user_id IS NOT NULL AND me.auth_user_id = st.auth_user_id)
     AND (nullif(btrim(coalesce(st.lineworks_user_id, '')), '') IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM public."Workers" lw
             WHERE st.auth_user_id IS NOT NULL
               AND lw.auth_user_id = st.auth_user_id
               AND lw.resignation_date IS NULL
               AND nullif(btrim(coalesce(lw.lineworks_user_id, '')), '') IS NOT NULL))
   ORDER BY st.id;
$$;

ALTER FUNCTION "public"."_enqueue_paid_leave_to_office"("p_kind" "text", "p_request_id" bigint, "p_message" "text", "p_except_worker" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_enqueue_paid_leave_to_worker"("p_kind" "text", "p_request_id" bigint, "p_worker_id" bigint, "p_message" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_staff_id bigint;
BEGIN
  IF p_worker_id IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = p_worker_id
                  AND nullif(btrim(coalesce(w.lineworks_user_id, '')), '') IS NOT NULL) THEN
    SELECT st.id INTO v_staff_id
      FROM office_staff st JOIN "Workers" w ON w.auth_user_id = st.auth_user_id
     WHERE w.id = p_worker_id AND st.auth_user_id IS NOT NULL
       AND nullif(btrim(coalesce(st.lineworks_user_id, '')), '') IS NOT NULL
     ORDER BY st.id LIMIT 1;
  END IF;
  IF v_staff_id IS NOT NULL THEN
    PERFORM public._enqueue_notification(p_kind, 'paid_leave_requests', p_request_id, 'staff', v_staff_id, p_message);
  ELSE
    PERFORM public._enqueue_notification(p_kind, 'paid_leave_requests', p_request_id, 'worker', p_worker_id, p_message);
  END IF;
END;
$$;

ALTER FUNCTION "public"."_enqueue_paid_leave_to_worker"("p_kind" "text", "p_request_id" bigint, "p_worker_id" bigint, "p_message" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_fmt_hours"("p" numeric) RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT to_char(coalesce(p, 0), 'FM9990.0');
$$;

ALTER FUNCTION "public"."_fmt_hours"("p" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_insert_paid_leave_assignment"("p_worker_id" bigint, "p_date" "date", "p_part" "text") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_insert_paid_leave_assignment"("p_worker_id" bigint, "p_date" "date", "p_part" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_is_non_working_day"("p_date" "date") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT extract(dow FROM p_date) = 0 OR EXISTS (
    SELECT 1 FROM "CompanyHolidays" ch
     WHERE ch.date = p_date
       AND (ch.description IS NULL OR btrim(ch.description) IN ('', '休日'))
  );
$$;

ALTER FUNCTION "public"."_is_non_working_day"("p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_is_paid_leave_approver"("p_request_id" bigint) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM paid_leave_request_steps s
     WHERE s.request_id = p_request_id
       AND s.approver_worker_id IS NOT NULL
       AND s.approver_worker_id = public.current_employee_id());
$$;

ALTER FUNCTION "public"."_is_paid_leave_approver"("p_request_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_kick_lineworks_dispatch"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public', 'extensions'
    AS $$
BEGIN
  PERFORM net.http_post(
    url := public._lineworks_dispatch_url(),
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dispatch-token', (SELECT token FROM public.lineworks_dispatch_token WHERE id = 1)),
    timeout_milliseconds := 30000
  );
EXCEPTION WHEN OTHERS THEN
  -- 呼べなくても 5 分おきの送り直しで拾うので、元の保存は止めない
  RAISE WARNING 'lineworks-dispatch を呼べませんでした: %', SQLERRM;
END;
$$;

ALTER FUNCTION "public"."_kick_lineworks_dispatch"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_late_overtime_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT round(
    COALESCE((SELECT SUM(GREATEST(COALESCE(overtime_hours, 0) - COALESCE(early_overtime_hours, 0), 0))
                FROM public."TaskRecords"
               WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
    + COALESCE((SELECT early_unapproved_hours FROM public."WorkerDailyDepartures"
                 WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
  , 2);
$$;

ALTER FUNCTION "public"."_late_overtime_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_leave_part"("p_title" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE
    WHEN p_title IN ('有給', '振休') THEN 'full'
    WHEN p_title IN ('有給(午前)', '振休(午前)') THEN 'am'
    WHEN p_title IN ('有給(午後)', '振休(午後)') THEN 'pm'
    ELSE NULL
  END;
$$;

ALTER FUNCTION "public"."_leave_part"("p_title" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_leave_target_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") RETURNS "record"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false) THEN
    SELECT e.worker_id, e.worker_name INTO worker_id, worker_name
      FROM public._effective_worker(p_worker_id, p_worker_name) e;
  ELSIF p_worker_id IS NOT NULL AND p_worker_id = public.current_employee_id() THEN
    SELECT w.id, NULLIF(btrim(w.name), '') INTO worker_id, worker_name FROM "Workers" w WHERE w.id = p_worker_id;
  ELSE
    RAISE EXCEPTION '休みを登録する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF worker_id IS NULL OR worker_name IS NULL THEN
    RAISE EXCEPTION '休みの登録内容が不正です。' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_declared_worker(worker_id, worker_name) THEN
    RAISE EXCEPTION '作業員の ID と名前が一致しません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = worker_id AND w.subcontractor_id IS NULL) THEN
    RAISE EXCEPTION '作業員が見つかりません。' USING ERRCODE = '22023';
  END IF;
END;
$$;

ALTER FUNCTION "public"."_leave_target_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_leave_weight"("p_title" "text") RETURNS numeric
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE p_title
    WHEN '有給' THEN 1.0 WHEN '振休' THEN 1.0
    WHEN '有給(午前)' THEN 0.5 WHEN '有給(午後)' THEN 0.5
    WHEN '振休(午前)' THEN 0.5 WHEN '振休(午後)' THEN 0.5
    ELSE NULL
  END;
$$;

ALTER FUNCTION "public"."_leave_weight"("p_title" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_lineworks_dispatch_tick"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  UPDATE public.notification_outbox
     SET status = 'failed', last_error = coalesce(last_error, '送信が途中で止まりました。')
   WHERE status = 'sending' AND attempts >= 3 AND last_attempt_at < now() - interval '10 minutes';

  IF EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE status = 'pending'
        OR (status = 'failed'  AND attempts < 3)
        OR (status = 'sending' AND attempts < 3 AND last_attempt_at < now() - interval '10 minutes')
  ) THEN
    PERFORM public._kick_lineworks_dispatch();
  END IF;
END;
$$;

ALTER FUNCTION "public"."_lineworks_dispatch_tick"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_lineworks_dispatch_url"() RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT 'http://127.0.0.1:9/e2e-disabled'::text;
$$;

ALTER FUNCTION "public"."_lineworks_dispatch_url"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_nonnull_all_distinct"("p_ids" bigint[]) RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT count(x) = count(DISTINCT x) FROM unnest(p_ids) AS x;
$$;

ALTER FUNCTION "public"."_nonnull_all_distinct"("p_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_notification_outbox_kick"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF coalesce(current_setting('app.lineworks_dispatch_kicked', true), '') <> 'on' THEN
    PERFORM set_config('app.lineworks_dispatch_kicked', 'on', true);
    PERFORM public._kick_lineworks_dispatch();
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_notification_outbox_kick"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_notify_estimate_status"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  v_head text;
  v_customer text;
  v_requester text;
  v_approver text;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;
  IF NEW.status NOT IN ('pending', 'approved', 'returned') THEN
    RETURN NULL;
  END IF;

  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled THEN
    RETURN NULL;
  END IF;

  -- 依頼者と承認者が同じ人なら送らない
  IF NEW.staff_id IS NOT DISTINCT FROM NEW.approver_staff_id THEN
    RETURN NULL;
  END IF;

  SELECT name INTO v_customer FROM public."Customers" WHERE id = NEW.customer_id;
  SELECT name INTO v_requester FROM public.office_staff WHERE id = NEW.staff_id;
  SELECT name INTO v_approver FROM public.office_staff WHERE id = NEW.approver_staff_id;

  -- 金額はトークに残るので入れない
  v_head := '見積 No.' || NEW.estimate_number
    || CASE WHEN nullif(btrim(coalesce(v_customer, '')), '') IS NOT NULL THEN E'\n' || btrim(v_customer) || ' 様' ELSE '' END
    || CASE WHEN nullif(btrim(coalesce(NEW.title, '')), '') IS NOT NULL THEN E'\n' || left(btrim(NEW.title), 100) ELSE '' END;

  IF NEW.status = 'pending' THEN
    IF NEW.approver_staff_id IS NOT NULL AND s.lineworks_notify_estimate_request THEN
      PERFORM public._enqueue_notification(
        'estimate_pending', 'estimates', NEW.id, 'staff', NEW.approver_staff_id,
        '【見積の承認依頼】' || E'\n' || v_head
          || CASE WHEN v_requester IS NOT NULL THEN E'\n依頼: ' || v_requester ELSE '' END
          || E'\n管理者画面の見積一覧から確認してください。');
    END IF;
  ELSIF NEW.staff_id IS NOT NULL AND s.lineworks_notify_estimate_result THEN
    PERFORM public._enqueue_notification(
      CASE WHEN NEW.status = 'approved' THEN 'estimate_approved' ELSE 'estimate_returned' END,
      'estimates', NEW.id, 'staff', NEW.staff_id,
      CASE WHEN NEW.status = 'approved' THEN '【見積が承認されました】' ELSE '【見積が差し戻されました】' END
        || E'\n' || v_head
        || CASE WHEN v_approver IS NOT NULL THEN E'\n承認者: ' || v_approver ELSE '' END
        || CASE WHEN NEW.status = 'returned' AND nullif(btrim(coalesce(NEW.returned_reason, '')), '') IS NOT NULL
                THEN E'\n理由: ' || left(btrim(NEW.returned_reason), 300) ELSE '' END);
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'LINE WORKS 通知の作成に失敗しました (estimates: %): %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_notify_estimate_status"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_notify_paid_leave_pending"("p_request_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  r public.paid_leave_requests;
  v_name text;
  v_total integer;
  v_approver bigint;
  v_body text;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN;
  END IF;
  SELECT * INTO r FROM public.paid_leave_requests WHERE id = p_request_id;
  IF NOT FOUND OR r.status <> 'pending' OR public._paid_leave_in_batch(r.group_id) THEN
    RETURN;
  END IF;
  SELECT btrim(name) INTO v_name FROM public."Workers" WHERE id = r.worker_id;
  SELECT count(*) INTO v_total FROM public.paid_leave_request_steps WHERE request_id = r.id;
  v_approver := public._paid_leave_current_approver(r.id);

  v_body := E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_when(r.leave_date, r.part)
    || E'\n' || CASE r.source WHEN 'advance' THEN '事前の申請' WHEN 'daily_report' THEN '日報から' ELSE '配置表から（代理）' END
    || CASE WHEN v_total > 1 THEN '・' || r.current_step || '/' || v_total || ' 段目' ELSE '' END
    || CASE WHEN nullif(btrim(coalesce(r.reason, '')), '') IS NOT NULL THEN E'\n理由: ' || left(btrim(r.reason), 200) ELSE '' END
    || CASE WHEN r.insufficient_balance THEN E'\n※ 残日数が足りません' ELSE '' END;

  IF v_approver IS NOT NULL THEN
    PERFORM public._enqueue_paid_leave_to_worker('paid_leave_pending', r.id, v_approver,
      '【有給の承認待ち】' || v_body || E'\n「休み」の画面から承認してください。');
  ELSE
    PERFORM public._enqueue_paid_leave_to_office('paid_leave_pending', r.id,
      '【有給の承認待ち（承認者なし）】' || v_body
        || E'\n管理者画面の「従業員」→「有給」→「申請」から決めてください。', r.worker_id);
  END IF;
END;
$$;

ALTER FUNCTION "public"."_notify_paid_leave_pending"("p_request_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_notify_paid_leave_pending_many"("p_ids" bigint[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  g record;
  v_name text;
  v_first public.paid_leave_requests;
  v_total integer;
  v_body text;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN;
  END IF;

  FOR g IN
    SELECT x.approver, array_agg(x.id ORDER BY x.leave_date, x.id) AS ids, bool_or(x.insufficient_balance) AS short
      FROM (SELECT r.id, r.leave_date, r.insufficient_balance, public._paid_leave_current_approver(r.id) AS approver
              FROM public.paid_leave_requests r
             WHERE r.id = ANY (p_ids) AND r.status = 'pending') x
     GROUP BY x.approver
     ORDER BY min(x.leave_date)
  LOOP
    SELECT * INTO v_first FROM public.paid_leave_requests WHERE id = g.ids[1];
    SELECT btrim(name) INTO v_name FROM public."Workers" WHERE id = v_first.worker_id;
    SELECT count(*) INTO v_total FROM public.paid_leave_request_steps WHERE request_id = v_first.id;
    v_body := E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_range_text(g.ids)
      || E'\n' || CASE v_first.source WHEN 'admin' THEN '代理（' || coalesce(v_first.requested_by_name, '事務所') || ' が入力）'
                                      ELSE '本人が入力' END
      || '・期間でまとめて申請'
      || CASE WHEN v_total > 1 THEN '・' || v_first.current_step || '/' || v_total || ' 段目' ELSE '' END
      || CASE WHEN nullif(btrim(coalesce(v_first.reason, '')), '') IS NOT NULL THEN E'\n理由: ' || left(btrim(v_first.reason), 200) ELSE '' END
      || CASE WHEN g.short THEN E'\n※ 残日数が足りません' ELSE '' END;

    IF g.approver IS NOT NULL THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_pending', v_first.id, g.approver,
        '【有給の承認待ち】' || v_body || E'\n「休み」の画面から、まとめて承認できます。');
    ELSE
      PERFORM public._enqueue_paid_leave_to_office('paid_leave_pending', v_first.id,
        '【有給の承認待ち（承認者なし）】' || v_body
          || E'\n管理者画面の「従業員」→「有給」→「申請」から決めてください。', v_first.worker_id);
    END IF;
  END LOOP;
END;
$$;

ALTER FUNCTION "public"."_notify_paid_leave_pending_many"("p_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_notify_work_approval"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  v_is_overtime boolean := TG_TABLE_NAME = 'OvertimeApprovals';
  v_foreman_id bigint;
  v_manager1_id bigint;
  v_approver_id bigint;
  v_approver_name text;
  v_applicant_id bigint;
  v_detail text;
  v_reason text;
  v_head text;
  v_early numeric;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled THEN
    RETURN NULL;
  END IF;

  -- 本文の中身（現場・日付・人・時間/作業）
  v_head := public._project_label(NEW.project_id) || ' ' || to_char(NEW.date, 'FMMM/FMDD') || ' ' || btrim(NEW.worker_name);
  -- 2 つの表で列が違う。plpgsql は式ごとに NEW の列を解決するので、片方にしかない列は IF の中でだけ読む
  IF v_is_overtime THEN
    -- requested_hours は承認が要る時間外の合計で、条件外の早出も含む（20261130000000 の _late_overtime_total）。
    -- 早出の内訳（requested_early_hours）は、日報の保存で申請を作った「あと」に別の UPDATE で入る
    -- （_sync_overtime_approval_from_records）。承認待ちになった時点ではまだ古いので、日報から数え直す
    IF NEW.status = 'pending' THEN
      v_early := LEAST(coalesce(public._unapproved_early_total(NEW.project_id, NEW.worker_name, NEW.date), 0),
                       coalesce(NEW.requested_hours, 0));
    ELSE
      v_early := coalesce(NEW.requested_early_hours, 0);
    END IF;
    v_detail := '時間外 ' || public._fmt_hours(NEW.requested_hours) || ' 時間'
      || CASE WHEN v_early > 0 THEN '（うち早出 ' || public._fmt_hours(v_early) || ' 時間）' ELSE '' END;
    v_reason := nullif(btrim(coalesce(NEW.reason, '')), '');
  ELSE
    v_detail := '作業手当（' || coalesce(nullif(array_to_string(
      CASE WHEN NEW.status = 'approved' THEN coalesce(NEW.approved_task_names, NEW.task_names) ELSE NEW.task_names END,
      '・'), ''), '対象作業') || '）';
  END IF;

  -- 承認待ちになった（作られた、または承認済み等から戻った）→ 承認する人へ（Q3。承認待ちのまま直したときは送らない: Q4）
  IF NEW.status = 'pending'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'pending')
     AND s.lineworks_notify_approval_pending THEN

    SELECT foreman_worker_id, site_manager_1_worker_id
      INTO v_foreman_id, v_manager1_id
      FROM public."Projects" WHERE id = NEW.project_id;

    -- 承認の振り分けは docs/specs/site-manager-overtime-approval.md §1.2 と同じ
    IF v_is_overtime AND v_manager1_id IS NOT NULL
       AND public.is_site_manager_member(NEW.project_id, NEW.worker_name) THEN
      v_approver_id := v_manager1_id;
    ELSE
      v_approver_id := v_foreman_id;
    END IF;

    -- 承認する人がいない（Q6）、または本人が承認する人（Q5）なら送らない
    IF v_approver_id IS NOT NULL THEN
      SELECT name INTO v_approver_name FROM public."Workers" WHERE id = v_approver_id;
      IF btrim(coalesce(v_approver_name, '')) <> btrim(NEW.worker_name) THEN
        PERFORM public._enqueue_notification(
          CASE WHEN v_is_overtime THEN 'overtime_pending' ELSE 'allowance_pending' END,
          TG_TABLE_NAME, NEW.id, 'worker', v_approver_id,
          CASE WHEN v_is_overtime THEN '【残業の承認待ち】' ELSE '【作業手当の承認待ち】' END
            || E'\n' || v_head || E'\n' || v_detail
            || CASE WHEN v_reason IS NOT NULL THEN E'\n理由: ' || left(v_reason, 200) ELSE '' END
            || E'\n作業員画面から承認してください。');
      END IF;
    END IF;
  END IF;

  -- 承認済みになった → 申請した作業員へ。自分で承認したとき（approve_* が確認済みにする）は送らない（Q5）
  IF TG_OP = 'UPDATE'
     AND NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved'
     AND NEW.acknowledged_at IS NULL
     AND btrim(coalesce(NEW.approved_by, '')) <> btrim(NEW.worker_name)
     AND s.lineworks_notify_approval_result THEN

    v_applicant_id := public._active_worker_id_by_name(NEW.worker_name);
    IF v_applicant_id IS NOT NULL THEN
      PERFORM public._enqueue_notification(
        CASE WHEN v_is_overtime THEN 'overtime_approved' ELSE 'allowance_approved' END,
        TG_TABLE_NAME, NEW.id, 'worker', v_applicant_id,
        CASE WHEN v_is_overtime THEN '【残業が承認されました】' ELSE '【作業手当が承認されました】' END
          || E'\n' || v_head || E'\n' || v_detail
          || CASE WHEN nullif(btrim(coalesce(NEW.approved_by, '')), '') IS NOT NULL
                  THEN E'\n承認: ' || btrim(NEW.approved_by) ELSE '' END);
    END IF;
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'LINE WORKS 通知の作成に失敗しました (%: %): %', TG_TABLE_NAME, NEW.id, SQLERRM;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_notify_work_approval"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_available"("p_worker_id" bigint, "p_date" "date", "p_exclude_request" bigint DEFAULT NULL::bigint) RETURNS numeric
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_paid_leave_available"("p_worker_id" bigint, "p_date" "date", "p_exclude_request" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_current_approver"("p_request_id" bigint) RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT s.approver_worker_id
    FROM public.paid_leave_requests r
    JOIN public.paid_leave_request_steps s ON s.request_id = r.id AND s.step = r.current_step
    JOIN public."Workers" w ON w.id = s.approver_worker_id
   WHERE r.id = p_request_id AND r.status = 'pending'
     AND NOT public.is_resigned(w.resignation_date::text);
$$;

ALTER FUNCTION "public"."_paid_leave_current_approver"("p_request_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_event_decider"("p_approver" bigint, "p_decided_by" bigint) RETURNS bigint
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT CASE WHEN p_approver IS NOT NULL AND p_decided_by = p_approver THEN p_decided_by END;
$$;

ALTER FUNCTION "public"."_paid_leave_event_decider"("p_approver" bigint, "p_decided_by" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_grant_remaining"("p_grant_id" bigint, "p_exclude_request" bigint DEFAULT NULL::bigint) RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT g.days
       + COALESCE((SELECT sum(a.delta_days) FROM paid_leave_adjustments a WHERE a.grant_id = g.id), 0)
       - COALESCE((SELECT sum(u.days) FROM paid_leave_usages u
                    WHERE u.grant_id = g.id AND u.request_id IS DISTINCT FROM p_exclude_request), 0)
    FROM paid_leave_grants g WHERE g.id = p_grant_id;
$$;

ALTER FUNCTION "public"."_paid_leave_grant_remaining"("p_grant_id" bigint, "p_exclude_request" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_in_batch"("p_group" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE
    AS $$
  SELECT p_group IS NOT NULL AND p_group::text = COALESCE(current_setting('app.paid_leave_batch', true), '');
$$;

ALTER FUNCTION "public"."_paid_leave_in_batch"("p_group" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_on_assignment_added"("p_assignment_id" bigint, "p_worker_id" bigint, "p_date" "date", "p_part" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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
  -- 理由は「休み」画面の保存（save_worker_day_leave）が、この取引の中だけの設定で渡す
  PERFORM public._create_paid_leave_request(p_worker_id, p_date, p_part, v_source,
    NULLIF(btrim(COALESCE(current_setting('app.paid_leave_reason', true), '')), ''), p_assignment_id, v_insufficient);
END;
$$;

ALTER FUNCTION "public"."_paid_leave_on_assignment_added"("p_assignment_id" bigint, "p_worker_id" bigint, "p_date" "date", "p_part" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_on_assignment_removed"("p_assignment_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_paid_leave_on_assignment_removed"("p_assignment_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_part"("p_title" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT CASE p_title WHEN '有給' THEN 'full' WHEN '有給(午前)' THEN 'am' WHEN '有給(午後)' THEN 'pm' END;
$$;

ALTER FUNCTION "public"."_paid_leave_part"("p_title" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_range_text"("p_ids" bigint[]) RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT CASE
           WHEN count(*) = 0 THEN ''
           WHEN count(*) = 1 THEN public._paid_leave_when(min(r.leave_date), min(r.part))
           ELSE public._paid_leave_when(min(r.leave_date), NULL) || '〜' || public._paid_leave_when(max(r.leave_date), NULL)
                || '（' || trim_scale(sum(r.days))::text || ' 日）'
         END
    FROM public.paid_leave_requests r
   WHERE r.id = ANY (p_ids);
$$;

ALTER FUNCTION "public"."_paid_leave_range_text"("p_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_requests_log_event"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_kind text;
  v_decider bigint;
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status = 'pending' THEN
        v_kind := 'requested';
      END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
      -- 配置表の「元に戻す」: 戻した取り下げ・取り消しの記録を消す（元の申請・許可の記録は残っている）
      IF OLD.ended_by_removal AND NOT NEW.ended_by_removal
         AND OLD.status IN ('withdrawn', 'cancelled') AND NEW.status IN ('pending', 'approved') THEN
        DELETE FROM public.paid_leave_events e
         WHERE e.id = (SELECT e2.id FROM public.paid_leave_events e2
                        WHERE e2.request_id = NEW.id AND e2.kind = OLD.status
                        ORDER BY e2.occurred_at DESC, e2.id DESC LIMIT 1);
      ELSIF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') THEN
        v_kind := NEW.status;
        SELECT public._paid_leave_event_decider(st.approver_worker_id, st.decided_by_worker_id) INTO v_decider
          FROM public.paid_leave_request_steps st
         WHERE st.request_id = NEW.id AND st.decision = NEW.status
         ORDER BY st.decided_at DESC NULLS LAST, st.step DESC LIMIT 1;
      ELSIF OLD.status = 'pending' AND NEW.status = 'withdrawn' THEN
        v_kind := 'withdrawn';
      ELSIF OLD.status = 'approved' AND NEW.status = 'cancelled' THEN
        v_kind := 'cancelled';
      END IF;
    END IF;

    IF v_kind IS NOT NULL THEN
      INSERT INTO public.paid_leave_events (request_id, kind, decided_by_worker_id) VALUES (NEW.id, v_kind, v_decider);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- お知らせの記録に失敗しても、申請の操作は止めない
    RAISE WARNING '有給のお知らせを記録できませんでした: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_paid_leave_requests_log_event"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_requests_notify"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.system_settings;
  v_name text;
  v_when text;
  v_comment text;
  v_applicant_uid uuid;
  v_approver record;
  v_recipient record;
  v_step_approver bigint;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled THEN
    RETURN NULL;
  END IF;
  -- まとめて決めた・取りやめた: その RPC がまとめて 1 通積む
  IF public._paid_leave_in_batch(NEW.group_id) THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT btrim(name), auth_user_id INTO v_name, v_applicant_uid FROM public."Workers" WHERE id = NEW.worker_id;
    v_when := public._paid_leave_when(NEW.leave_date, NEW.part);

    -- 配置表の「元に戻す」で元の状態に戻った: 取り消し・取り下げを知らせた相手にだけ、戻ったことを知らせる
    IF OLD.ended_by_removal AND NOT NEW.ended_by_removal THEN
      IF OLD.status = 'cancelled' AND NEW.status = 'approved' THEN
        FOR v_recipient IN
          SELECT DISTINCT o.recipient_type, o.recipient_id FROM public.notification_outbox o
           WHERE o.kind = 'paid_leave_cancelled' AND o.source_table = 'paid_leave_requests'
             AND o.source_id IN (SELECT r2.id FROM public.paid_leave_requests r2
                                  WHERE r2.id = NEW.id OR (NEW.group_id IS NOT NULL AND r2.group_id = NEW.group_id))
           ORDER BY o.recipient_type, o.recipient_id
        LOOP
          PERFORM public._enqueue_notification('paid_leave_approved', 'paid_leave_requests', NEW.id,
            v_recipient.recipient_type, v_recipient.recipient_id,
            '【有給の取り消しを元に戻しました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
              || E'\n配置表に戻り、承認済みのままです。');
        END LOOP;
      ELSIF OLD.status = 'withdrawn' AND NEW.status = 'pending'
            AND public._paid_leave_was_notified('paid_leave_withdrawn', NEW.id) THEN
        PERFORM public._notify_paid_leave_pending(NEW.id);
      END IF;

    -- 次の段の承認待ちになった
    ELSIF NEW.status = 'pending' AND OLD.status = 'pending' AND NEW.current_step IS DISTINCT FROM OLD.current_step THEN
      PERFORM public._notify_paid_leave_pending(NEW.id);

    -- 承認された（最後の段）
    ELSIF NEW.status = 'approved' AND OLD.status = 'pending' AND s.lineworks_notify_approval_result THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_approved', NEW.id, NEW.worker_id,
        '【有給が承認されました】' || E'\n' || v_when || E'\n配置表に入りました。');

    -- 却下された
    ELSIF NEW.status = 'rejected' AND OLD.status = 'pending' AND s.lineworks_notify_approval_result THEN
      SELECT nullif(btrim(st.comment), '') INTO v_comment FROM public.paid_leave_request_steps st
       WHERE st.request_id = NEW.id AND st.decision = 'rejected' ORDER BY st.step DESC LIMIT 1;
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_rejected', NEW.id, NEW.worker_id,
        '【有給が却下されました】' || E'\n' || v_when
          || CASE WHEN v_comment IS NOT NULL THEN E'\n理由: ' || left(v_comment, 200) ELSE '' END);

    -- 承認後に取り消された
    ELSIF NEW.status = 'cancelled' AND OLD.status = 'approved' AND s.lineworks_notify_approval_result THEN
      IF NEW.cancelled_by IS NOT NULL AND NEW.cancelled_by = v_applicant_uid THEN
        -- 本人が取り消した → 承認した人たち
        FOR v_approver IN
          SELECT DISTINCT st.decided_by_worker_id AS id FROM public.paid_leave_request_steps st
           WHERE st.request_id = NEW.id AND st.decision = 'approved'
             AND st.decided_by_worker_id IS NOT NULL AND st.decided_by_worker_id <> NEW.worker_id
        LOOP
          PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', NEW.id, v_approver.id,
            '【承認した有給が取り消されました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
              || CASE WHEN nullif(btrim(coalesce(NEW.cancel_reason, '')), '') IS NOT NULL
                      THEN E'\n理由: ' || left(btrim(NEW.cancel_reason), 200) ELSE '' END);
        END LOOP;
      ELSE
        -- 事務・管理者が取り消した → 本人
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', NEW.id, NEW.worker_id,
          '【有給が取り消されました】' || E'\n' || v_when
            || CASE WHEN nullif(btrim(coalesce(NEW.cancel_reason, '')), '') IS NOT NULL
                    THEN E'\n理由: ' || left(btrim(NEW.cancel_reason), 200) ELSE '' END
            || E'\n配置表からも消えました。');
      END IF;

    -- 承認待ちのまま取り下げられた（本人・配置表で消した・別の時間帯を入れた）。承認待ちを知らせていたときだけ
    ELSIF NEW.status = 'withdrawn' AND OLD.status = 'pending' AND s.lineworks_notify_approval_pending
          AND public._paid_leave_was_notified('paid_leave_pending', NEW.id) THEN
      SELECT st.approver_worker_id INTO v_step_approver
        FROM public.paid_leave_request_steps st JOIN public."Workers" w ON w.id = st.approver_worker_id
       WHERE st.request_id = NEW.id AND st.step = OLD.current_step
         AND NOT public.is_resigned(w.resignation_date::text);
      v_comment := '【有給の申請が取り下げられました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
        || CASE WHEN nullif(btrim(coalesce(NEW.cancel_reason, '')), '') IS NOT NULL
                THEN E'\n理由: ' || left(btrim(NEW.cancel_reason), 200) ELSE '' END
        || E'\n承認は要りません。';
      IF v_step_approver IS NOT NULL THEN
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_withdrawn', NEW.id, v_step_approver, v_comment);
      ELSE
        PERFORM public._enqueue_paid_leave_to_office('paid_leave_withdrawn', NEW.id, v_comment, NEW.worker_id);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_paid_leave_requests_notify"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_requests_set_group"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NEW.group_id IS NULL THEN
    NEW.group_id := NULLIF(COALESCE(current_setting('app.paid_leave_group', true), ''), '')::uuid;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_paid_leave_requests_set_group"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_requests_set_requester_name"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.requested_by IS NOT NULL AND NEW.requested_by_name IS NULL THEN
    NEW.requested_by_name := COALESCE(
      (SELECT s.name FROM office_staff s WHERE s.auth_user_id = NEW.requested_by ORDER BY s.id LIMIT 1),
      (SELECT w.name FROM "Workers" w WHERE w.id = public.current_worker_id()));
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_paid_leave_requests_set_requester_name"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_steps_notify"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.step = 1 THEN
    BEGIN
      PERFORM public._notify_paid_leave_pending(NEW.request_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
    END;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_paid_leave_steps_notify"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_title"("p_part" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT CASE p_part WHEN 'full' THEN '有給' WHEN 'am' THEN '有給(午前)' WHEN 'pm' THEN '有給(午後)' END;
$$;

ALTER FUNCTION "public"."_paid_leave_title"("p_part" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_was_notified"("p_kind" "text", "p_request_id" bigint) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.notification_outbox o
     WHERE o.kind = p_kind AND o.source_table = 'paid_leave_requests'
       AND o.source_id IN (
         SELECT r2.id FROM public.paid_leave_requests r1
           JOIN public.paid_leave_requests r2 ON r2.id = r1.id OR (r1.group_id IS NOT NULL AND r2.group_id = r1.group_id)
          WHERE r1.id = p_request_id));
$$;

ALTER FUNCTION "public"."_paid_leave_was_notified"("p_kind" "text", "p_request_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_paid_leave_when"("p_date" "date", "p_part" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT to_char(p_date, 'FMMM/FMDD') || '（' || (ARRAY['日','月','火','水','木','金','土'])[extract(dow FROM p_date)::int + 1] || '）'
    || CASE p_part WHEN 'full' THEN '終日' WHEN 'am' THEN '午前' WHEN 'pm' THEN '午後' ELSE '' END;
$$;

ALTER FUNCTION "public"."_paid_leave_when"("p_date" "date", "p_part" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_project_label"("p_project_id" bigint) RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT coalesce(nullif(btrim(short_name), ''), nullif(btrim(name), ''), '現場')
    FROM public."Projects" WHERE id = p_project_id;
$$;

ALTER FUNCTION "public"."_project_label"("p_project_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_projects_link_supplier_ledger"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.project_code IS NOT NULL AND OLD.project_code <> ''
     AND NEW.project_code IS DISTINCT FROM OLD.project_code THEN
    UPDATE public."SupplierLedgerEntries"
       SET project_id = NULL
     WHERE project_id = NEW.id
       AND project_code = OLD.project_code;
  END IF;
  IF NEW.project_code IS NOT NULL AND NEW.project_code <> '' THEN
    UPDATE public."SupplierLedgerEntries"
       SET project_id = NEW.id
     WHERE project_id IS NULL
       AND project_code = NEW.project_code;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_projects_link_supplier_ledger"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_put_worker_departure"("p_worker" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone) RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_old_project bigint;
  v_first time;
BEGIN
  SELECT project_id INTO v_old_project FROM public."WorkerDailyDepartures"
   WHERE worker_name = p_worker AND date = p_date FOR UPDATE;

  IF p_departure_time IS NULL THEN
    DELETE FROM public."WorkerDailyDepartures" WHERE worker_name = p_worker AND date = p_date;
    RETURN v_old_project;
  END IF;

  IF NOT public._early_rule_active(p_date) THEN
    RAISE EXCEPTION '早出の新しいルールの適用開始日より前の日には、出発時間を入れられません。' USING ERRCODE = '22023';
  END IF;

  SELECT min(start_time) INTO v_first FROM public."TaskRecords"
   WHERE worker_name = p_worker AND date = p_date AND project_id = p_project_id AND start_time IS NOT NULL;
  IF v_first IS NULL OR v_first <= p_departure_time THEN
    RAISE EXCEPTION '出発時間は、この現場での作業の開始時刻より前にしてください。' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public."WorkerDailyDepartures" AS d (worker_name, date, project_id, departure_time, updated_at)
  VALUES (p_worker, p_date, p_project_id, p_departure_time, now())
  ON CONFLICT (worker_name, date) DO UPDATE SET
    project_id = EXCLUDED.project_id,
    departure_time = EXCLUDED.departure_time,
    updated_at = now()
  WHERE (d.project_id, d.departure_time) IS DISTINCT FROM (EXCLUDED.project_id, EXCLUDED.departure_time);

  PERFORM public._refresh_worker_departure(p_worker, p_date);
  RETURN v_old_project;
END;
$$;

ALTER FUNCTION "public"."_put_worker_departure"("p_worker" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_reallocate_paid_leave_requests"("p_request_ids" bigint[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."_reallocate_paid_leave_requests"("p_request_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_refresh_worker_departure"("p_worker" "text", "p_date" "date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_row public."WorkerDailyDepartures";
  v_first time;
  v_dep numeric;
  v_first_min numeric;
  v_early_end numeric;
  v_travel_minutes integer;
  v_allowed time;
  v_actual time;
  v_target numeric;
  v_travel numeric := 0;
  v_early numeric := 0;
  v_unapproved numeric := 0;
BEGIN
  SELECT * INTO v_row FROM public."WorkerDailyDepartures"
   WHERE worker_name = p_worker AND date = p_date FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- 現場①での作業開始 = 出発先の現場の、その日のいちばん早い開始時刻
  SELECT min(start_time) INTO v_first FROM public."TaskRecords"
   WHERE worker_name = p_worker AND date = p_date AND project_id = v_row.project_id AND start_time IS NOT NULL;
  v_dep := public._time_minutes(v_row.departure_time);

  IF v_first IS NOT NULL AND public._time_minutes(v_first) > v_dep THEN
    v_first_min := public._time_minutes(v_first);
    v_travel := round((v_first_min - v_dep - public._break_overlap_minutes(p_worker, p_date, v_dep, v_first_min)) / 60, 2);
    v_early_end := LEAST(v_first_min, 480);
    IF v_dep < v_early_end THEN
      v_early := round((v_early_end - v_dep) / 60, 2);
      IF public._early_rule_active(p_date) THEN
        SELECT travel_minutes, work_start_allowed_time, actual_departure_time
          INTO v_travel_minutes, v_allowed, v_actual
          FROM public."Projects" WHERE id = v_row.project_id;
        IF v_travel_minutes IS NULL THEN
          v_unapproved := v_early;  -- 遠方の設定が無い現場への出発は、すべて承認が要る
        ELSE
          -- 承認の基準 = 実際の出発時間。無ければ出発の目安
          -- （（作業開始可能時刻、なければ 08:00）− 移動時間 を 15 分単位に切り下げた時刻）。
          -- 基準より前の分が承認対象。src/utils/workTimeUtils.ts の departureStandardMinutes と同じ
          v_target := COALESCE(
            public._time_minutes(v_actual),
            floor((COALESCE(public._time_minutes(v_allowed), 480) - v_travel_minutes) / 15) * 15
          );
          v_unapproved := round(GREATEST(0, LEAST(v_target, v_early_end) - v_dep) / 60, 2);
        END IF;
      END IF;
    END IF;
  END IF;

  UPDATE public."WorkerDailyDepartures"
     SET travel_hours = v_travel,
         early_ok_hours = v_early - v_unapproved,
         early_unapproved_hours = v_unapproved
   WHERE worker_name = p_worker AND date = p_date
     AND (travel_hours, early_ok_hours, early_unapproved_hours)
         IS DISTINCT FROM (v_travel, v_early - v_unapproved, v_unapproved);
END;
$$;

ALTER FUNCTION "public"."_refresh_worker_departure"("p_worker" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_subcontractor_in_ukeoi"("p_project_id" bigint, "p_subcontractor_id" bigint, "p_date" "date") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT p_subcontractor_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public."SubcontractContracts" c
        WHERE c.project_id = p_project_id
          AND c.subcontractor_id = p_subcontractor_id
          AND c.type = '請負'
          AND p_date BETWEEN c.start_date AND COALESCE(c.end_date, '9999-12-31'::date)
     );
$$;

ALTER FUNCTION "public"."_subcontractor_in_ukeoi"("p_project_id" bigint, "p_subcontractor_id" bigint, "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_supplier_ledger_link_project"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- 工事CDは前後の空白を落として持つ（空は NULL）
  NEW.project_code := NULLIF(btrim(NEW.project_code), '');
  IF TG_OP = 'UPDATE' AND NEW.project_code IS DISTINCT FROM OLD.project_code
     AND NEW.project_id IS NOT DISTINCT FROM OLD.project_id THEN
    -- 工事CDだけを直した: 前の紐付けは前の工事CDによるものなので外して付け直す
    NEW.project_id := NULL;
  END IF;
  IF NEW.project_id IS NULL AND NEW.project_code IS NOT NULL THEN
    SELECT p.id INTO NEW.project_id
      FROM public."Projects" p
     WHERE p.project_code = NEW.project_code;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_supplier_ledger_link_project"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_sync_overtime_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_total" numeric, "p_reason" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF COALESCE(p_total, 0) <= 0 THEN
    DELETE FROM public."OvertimeApprovals"
     WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date;
    RETURN;
  END IF;

  INSERT INTO public."OvertimeApprovals" AS o (project_id, worker_name, date, status, requested_hours, reason)
  VALUES (p_project_id, p_worker_name, p_date, 'pending', p_total, p_reason)
  ON CONFLICT (project_id, worker_name, date) DO UPDATE SET
    requested_hours = EXCLUDED.requested_hours,
    reason = COALESCE(EXCLUDED.reason, o.reason),
    updated_at = now(),
    status = CASE WHEN o.status = 'approved' AND o.approved_hours IS DISTINCT FROM EXCLUDED.requested_hours
                  THEN 'pending' ELSE o.status END,
    approved_by = CASE WHEN o.status = 'approved' AND o.approved_hours IS DISTINCT FROM EXCLUDED.requested_hours
                       THEN NULL ELSE o.approved_by END,
    approved_at = CASE WHEN o.status = 'approved' AND o.approved_hours IS DISTINCT FROM EXCLUDED.requested_hours
                       THEN NULL ELSE o.approved_at END,
    approved_hours = CASE WHEN o.status = 'approved' AND o.approved_hours IS DISTINCT FROM EXCLUDED.requested_hours
                          THEN NULL ELSE o.approved_hours END,
    acknowledged_at = CASE WHEN o.status = 'approved' AND o.approved_hours IS DISTINCT FROM EXCLUDED.requested_hours
                           THEN NULL ELSE o.acknowledged_at END;
END;
$$;

ALTER FUNCTION "public"."_sync_overtime_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_total" numeric, "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_sync_overtime_approval_from_records"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_reason" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_early numeric := public._unapproved_early_total(p_project_id, p_worker_name, p_date);
BEGIN
  PERFORM public._sync_overtime_approval(
    p_project_id, p_worker_name, p_date,
    public._late_overtime_total(p_project_id, p_worker_name, p_date), p_reason
  );
  UPDATE public."OvertimeApprovals"
     SET requested_early_hours = LEAST(v_early, requested_hours)
   WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date
     AND requested_early_hours IS DISTINCT FROM LEAST(v_early, requested_hours);
END;
$$;

ALTER FUNCTION "public"."_sync_overtime_approval_from_records"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_sync_task_record_approvals"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_overtime" boolean, "p_allowance" boolean, "p_reason" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_total numeric;
  v_requested numeric;
  v_found boolean;
BEGIN
  IF p_project_id IS NULL OR p_date IS NULL OR COALESCE(btrim(p_worker_name), '') = '' THEN
    RETURN;
  END IF;

  IF p_overtime THEN
    v_total := public._late_overtime_total(p_project_id, p_worker_name, p_date);
    SELECT o.requested_hours INTO v_requested FROM public."OvertimeApprovals" o
     WHERE o.project_id = p_project_id AND o.worker_name = p_worker_name AND o.date = p_date;
    v_found := FOUND;
    IF (v_found AND v_requested IS DISTINCT FROM v_total) OR (NOT v_found AND v_total > 0) THEN
      PERFORM public._sync_overtime_approval_from_records(p_project_id, p_worker_name, p_date, p_reason);
    ELSIF v_found THEN
      -- 承認が要る時間は同じ。早出の内訳だけ合わせる（版は進めない）
      UPDATE public."OvertimeApprovals" o
         SET requested_early_hours = LEAST(public._unapproved_early_total(p_project_id, p_worker_name, p_date), o.requested_hours)
       WHERE o.project_id = p_project_id AND o.worker_name = p_worker_name AND o.date = p_date
         AND o.requested_early_hours IS DISTINCT FROM
             LEAST(public._unapproved_early_total(p_project_id, p_worker_name, p_date), o.requested_hours);
    END IF;
  END IF;

  IF p_allowance THEN
    PERFORM public._sync_work_allowance_approval(
      p_project_id, p_worker_name, p_date,
      ARRAY(
        SELECT DISTINCT pt.name
          FROM public."TaskRecords" t
          JOIN public."ProjectTasks" pt ON pt.id = t.project_task_id
         WHERE t.project_id = p_project_id
           AND t.worker_name = p_worker_name
           AND t.date = p_date
           AND COALESCE(t.work_allowance, false)
         ORDER BY pt.name
      )
    );
  END IF;
END;
$$;

ALTER FUNCTION "public"."_sync_task_record_approvals"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_overtime" boolean, "p_allowance" boolean, "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_sync_work_allowance_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_task_names" "text"[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_names text[] := ARRAY(SELECT n FROM unnest(COALESCE(p_task_names, '{}')) n WHERE COALESCE(n, '') <> '');
  v_sorted text[] := ARRAY(SELECT n FROM unnest(v_names) n ORDER BY n);
BEGIN
  IF cardinality(v_names) = 0 THEN
    DELETE FROM public."WorkAllowanceApprovals"
     WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date;
    RETURN;
  END IF;

  INSERT INTO public."WorkAllowanceApprovals" AS w (project_id, worker_name, date, status, task_names)
  VALUES (p_project_id, p_worker_name, p_date, 'pending', v_names)
  ON CONFLICT (project_id, worker_name, date) DO UPDATE SET
    task_names = EXCLUDED.task_names,
    updated_at = now(),
    status = CASE WHEN w.status = 'approved'
                   AND ARRAY(SELECT n FROM unnest(COALESCE(w.approved_task_names, '{}')) n ORDER BY n) IS DISTINCT FROM v_sorted
                  THEN 'pending' ELSE w.status END,
    approved_by = CASE WHEN w.status = 'approved'
                   AND ARRAY(SELECT n FROM unnest(COALESCE(w.approved_task_names, '{}')) n ORDER BY n) IS DISTINCT FROM v_sorted
                  THEN NULL ELSE w.approved_by END,
    approved_at = CASE WHEN w.status = 'approved'
                   AND ARRAY(SELECT n FROM unnest(COALESCE(w.approved_task_names, '{}')) n ORDER BY n) IS DISTINCT FROM v_sorted
                  THEN NULL ELSE w.approved_at END,
    approved_task_names = CASE WHEN w.status = 'approved'
                   AND ARRAY(SELECT n FROM unnest(COALESCE(w.approved_task_names, '{}')) n ORDER BY n) IS DISTINCT FROM v_sorted
                  THEN NULL ELSE w.approved_task_names END,
    acknowledged_at = CASE WHEN w.status = 'approved'
                   AND ARRAY(SELECT n FROM unnest(COALESCE(w.approved_task_names, '{}')) n ORDER BY n) IS DISTINCT FROM v_sorted
                  THEN NULL ELSE w.acknowledged_at END;
END;
$$;

ALTER FUNCTION "public"."_sync_work_allowance_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_task_names" "text"[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_task_records_refresh_departure"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public._refresh_worker_departure(OLD.worker_name, OLD.date);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND (TG_OP = 'INSERT' OR (NEW.worker_name, NEW.date) IS DISTINCT FROM (OLD.worker_name, OLD.date)) THEN
    PERFORM public._refresh_worker_departure(NEW.worker_name, NEW.date);
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."_task_records_refresh_departure"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_task_records_set_early_overtime"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_split record;
BEGIN
  SELECT * INTO v_split
    FROM public._calc_early_split(NEW.start_time, NEW.end_time, NEW.overtime_hours, NEW.date, NEW.project_id);
  NEW.early_overtime_hours := v_split.early_ok;
  NEW.early_unapproved_hours := v_split.early_unapproved;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_task_records_set_early_overtime"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_time_minutes"("p_time" time without time zone) RETURNS numeric
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT EXTRACT(EPOCH FROM p_time)::numeric / 60;
$$;

ALTER FUNCTION "public"."_time_minutes"("p_time" time without time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_today_jst"() RETURNS "date"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$ SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date $$;

ALTER FUNCTION "public"."_today_jst"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_touch_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_touch_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_try_parse_date"("p" "text") RETURNS "date"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  m text[];
BEGIN
  m := regexp_match(btrim(coalesce(p, '')), '^(\d{4})[-/](\d{1,2})[-/](\d{1,2})');
  IF m IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN make_date(m[1]::int, m[2]::int, m[3]::int);
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;  -- 2026-02-30 のような存在しない日付
END;
$$;

ALTER FUNCTION "public"."_try_parse_date"("p" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_unapproved_early_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT round(
    COALESCE((SELECT SUM(COALESCE(early_unapproved_hours, 0)) FROM public."TaskRecords"
               WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
    + COALESCE((SELECT early_unapproved_hours FROM public."WorkerDailyDepartures"
                 WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
  , 2);
$$;

ALTER FUNCTION "public"."_unapproved_early_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_unset_site_manager_on_worker_delete"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  r record;
  v_ids bigint[];
BEGIN
  FOR r IN
    SELECT id, site_manager_1_worker_id AS m1, site_manager_2_worker_id AS m2,
           site_manager_3_worker_id AS m3, site_manager_4_worker_id AS m4
      FROM public."Projects"
     WHERE OLD.id IN (site_manager_1_worker_id, site_manager_2_worker_id,
                      site_manager_3_worker_id, site_manager_4_worker_id)
  LOOP
    SELECT COALESCE(array_agg(x ORDER BY ord), '{}') INTO v_ids
      FROM unnest(ARRAY[r.m1, r.m2, r.m3, r.m4]::bigint[]) WITH ORDINALITY AS t(x, ord)
     WHERE x IS NOT NULL AND x <> OLD.id;
    UPDATE public."Projects"
       SET site_manager_1_worker_id = v_ids[1],
           site_manager_2_worker_id = v_ids[2],
           site_manager_3_worker_id = v_ids[3],
           site_manager_4_worker_id = v_ids[4]
     WHERE id = r.id;
  END LOOP;
  RETURN OLD;
END;
$$;

ALTER FUNCTION "public"."_unset_site_manager_on_worker_delete"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_upsert_task_record"("p_row" "jsonb", "p_project_id" bigint, "p_date" "date", "p_worker_name" "text") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_task_id bigint := (p_row->>'project_task_id')::bigint;
  v_id bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."ProjectTasks" WHERE id = v_task_id AND "projectId" = p_project_id) THEN
    RAISE EXCEPTION '作業項目がこの現場にありません (task_id=%)', v_task_id USING ERRCODE = '22023';
  END IF;

  INSERT INTO public."TaskRecords" (
    project_id, project_task_id, date, worker_name,
    hours, overtime_hours, early_overtime_hours, start_time, end_time, note, work_allowance
  ) VALUES (
    p_project_id, v_task_id, p_date, p_worker_name,
    COALESCE((p_row->>'hours')::float8, 0),
    COALESCE((p_row->>'overtime_hours')::numeric, 0),
    COALESCE((p_row->>'early_overtime_hours')::numeric, 0),
    NULLIF(p_row->>'start_time', '')::time,
    NULLIF(p_row->>'end_time', '')::time,
    COALESCE(p_row->>'note', ''),
    COALESCE((p_row->>'work_allowance')::boolean, false)
  )
  ON CONFLICT (worker_name, date, project_task_id, start_time) WHERE start_time IS NOT NULL
  DO UPDATE SET
    hours = EXCLUDED.hours,
    overtime_hours = EXCLUDED.overtime_hours,
    early_overtime_hours = EXCLUDED.early_overtime_hours,
    end_time = EXCLUDED.end_time,
    note = EXCLUDED.note,
    work_allowance = EXCLUDED.work_allowance
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

ALTER FUNCTION "public"."_upsert_task_record"("p_row" "jsonb", "p_project_id" bigint, "p_date" "date", "p_worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."acknowledge_approvals"("p_worker_name" "text", "p_worker_id" bigint, "p_overtime_ids" bigint[], "p_allowance_ids" bigint[]) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_worker text;
  v_worker_id bigint;
BEGIN
  IF NOT (public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false)) THEN
    RAISE EXCEPTION 'お知らせを確認する権限がありません。' USING ERRCODE = '42501';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_worker_id, p_worker_name) e;
  IF v_worker IS NULL OR NOT public.is_declared_worker(v_worker_id, v_worker) THEN
    RAISE EXCEPTION '作業員の情報が名簿と一致しません。画面を読み込み直してください。' USING ERRCODE = '42501';
  END IF;

  UPDATE public."OvertimeApprovals"
     SET acknowledged_at = now()
   WHERE id = ANY(COALESCE(p_overtime_ids, '{}'))
     AND btrim(worker_name) = v_worker
     AND status = 'approved'
     AND acknowledged_at IS NULL;

  UPDATE public."WorkAllowanceApprovals"
     SET acknowledged_at = now()
   WHERE id = ANY(COALESCE(p_allowance_ids, '{}'))
     AND btrim(worker_name) = v_worker
     AND status = 'approved'
     AND acknowledged_at IS NULL;
END;
$$;

ALTER FUNCTION "public"."acknowledge_approvals"("p_worker_name" "text", "p_worker_id" bigint, "p_overtime_ids" bigint[], "p_allowance_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."add_paid_leave_adjustment"("p_grant_id" bigint, "p_delta" numeric, "p_reason" "text") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."add_paid_leave_adjustment"("p_grant_id" bigint, "p_delta" numeric, "p_reason" "text") OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ProjectTasks" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "startDate" "date",
    "endDate" "date",
    "order" bigint,
    "status" "text",
    "projectId" bigint,
    "serviceMasterId" bigint,
    "target_hours" bigint DEFAULT '0'::bigint,
    "progress_percentage" bigint,
    "name" "text",
    "estimated_amount" numeric DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."ProjectTasks" OWNER TO "postgres";

COMMENT ON COLUMN "public"."ProjectTasks"."progress_percentage" IS '進捗率';

CREATE OR REPLACE FUNCTION "public"."add_project_task"("p_project_id" bigint, "p_name" "text", "p_order" bigint, "p_worker_id" bigint, "p_worker_name" "text" DEFAULT NULL::"text") RETURNS "public"."ProjectTasks"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_has_foreman boolean;
  v_row public."ProjectTasks";
  v_worker_id bigint;
  v_worker text;
BEGIN
  SELECT foreman_worker_id IS NOT NULL INTO v_has_foreman FROM public."Projects" WHERE id = p_project_id;
  IF v_has_foreman IS NULL THEN
    RAISE EXCEPTION '現場が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_worker_id, p_worker_name) e;
  IF NOT (public.is_office_or_admin()
          OR (COALESCE(public.current_staff_role() = 'worker', false)
              AND (NOT v_has_foreman OR public.is_declared_foreman(p_project_id, v_worker_id, v_worker)))) THEN
    RAISE EXCEPTION '作業項目の追加は職長のみ可能です。（画面が古い場合は読み込み直してください）' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(btrim(p_name), '') = '' THEN
    RAISE EXCEPTION '作業項目名を入力してください。' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public."ProjectTasks" ("projectId", name, target_hours, estimated_amount, "order", progress_percentage)
  VALUES (p_project_id, btrim(p_name), 0, 0, COALESCE(p_order, 1), 0)
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;

ALTER FUNCTION "public"."add_project_task"("p_project_id" bigint, "p_name" "text", "p_order" bigint, "p_worker_id" bigint, "p_worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."admin_delete_task_record"("p_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_old public."TaskRecords"%ROWTYPE;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '日報を削除する権限がありません。' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public."TaskRecords" WHERE id = p_id RETURNING * INTO v_old;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM public._sync_task_record_approvals(
    v_old.project_id, v_old.worker_name, v_old.date, true, COALESCE(v_old.work_allowance, false), NULL);
END;
$$;

ALTER FUNCTION "public"."admin_delete_task_record"("p_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."admin_update_task_record"("p_id" bigint, "p_changes" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_old public."TaskRecords"%ROWTYPE;
  v_new public."TaskRecords"%ROWTYPE;
  v_reason text;
  v_moved boolean;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '日報を直す権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) k
                 WHERE k NOT IN ('date', 'project_task_id', 'worker_name', 'hours', 'note'))
     OR (p_changes ? 'date' AND NULLIF(p_changes->>'date', '') IS NULL)
     OR (p_changes ? 'project_task_id' AND NULLIF(p_changes->>'project_task_id', '') IS NULL) THEN
    RAISE EXCEPTION '日報の保存内容が不正です。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_old FROM public."TaskRecords" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'この日報は既に削除されています。画面を読み込み直してください。' USING ERRCODE = 'P0002';
  END IF;

  -- 作業項目は同じ現場のものに限る
  IF p_changes ? 'project_task_id' AND NOT EXISTS (
       SELECT 1 FROM public."ProjectTasks"
        WHERE id = (p_changes->>'project_task_id')::bigint AND "projectId" = v_old.project_id) THEN
    RAISE EXCEPTION 'この現場の作業項目ではありません。' USING ERRCODE = '22023';
  END IF;

  BEGIN
    UPDATE public."TaskRecords" t SET
      date            = CASE WHEN p_changes ? 'date' THEN (p_changes->>'date')::date ELSE t.date END,
      project_task_id = CASE WHEN p_changes ? 'project_task_id' THEN (p_changes->>'project_task_id')::bigint ELSE t.project_task_id END,
      worker_name     = CASE WHEN p_changes ? 'worker_name' THEN COALESCE(p_changes->>'worker_name', '') ELSE t.worker_name END,
      hours           = CASE WHEN p_changes ? 'hours' THEN COALESCE((p_changes->>'hours')::float8, 0) ELSE t.hours END,
      note            = CASE WHEN p_changes ? 'note' THEN COALESCE(p_changes->>'note', '') ELSE t.note END
    WHERE t.id = p_id
    RETURNING * INTO v_new;
  EXCEPTION WHEN unique_violation THEN
    -- task_records_worker_slot_key: 同じ作業員・日付・作業項目・開始時刻の行が既にある
    RAISE EXCEPTION '同じ作業員・日付・作業項目・開始時刻の日報が既にあります。' USING ERRCODE = '23505';
  END;

  v_moved := v_old.worker_name IS DISTINCT FROM v_new.worker_name OR v_old.date IS DISTINCT FROM v_new.date;

  IF v_moved THEN
    -- 移した先に申請が無いときだけ、元の申請の理由を引き継ぐ（_sync_overtime_approval は渡した理由で上書きするため）
    IF NOT EXISTS (SELECT 1 FROM public."OvertimeApprovals" o
                    WHERE o.project_id = v_new.project_id AND o.worker_name = v_new.worker_name AND o.date = v_new.date) THEN
      SELECT o.reason INTO v_reason FROM public."OvertimeApprovals" o
       WHERE o.project_id = v_old.project_id AND o.worker_name = v_old.worker_name AND o.date = v_old.date;
    END IF;
    -- 変更前（行が抜けた側）
    PERFORM public._sync_task_record_approvals(
      v_old.project_id, v_old.worker_name, v_old.date, true, COALESCE(v_old.work_allowance, false), NULL);
    -- 変更後（行が入った側）
    PERFORM public._sync_task_record_approvals(
      v_new.project_id, v_new.worker_name, v_new.date, true, COALESCE(v_new.work_allowance, false), v_reason);
  ELSIF v_old.project_task_id IS DISTINCT FROM v_new.project_task_id AND COALESCE(v_new.work_allowance, false) THEN
    -- 作業項目だけ変えた: 残業の合計は変わらない。作業手当の作業項目の名前だけ変わる
    PERFORM public._sync_task_record_approvals(
      v_new.project_id, v_new.worker_name, v_new.date, false, true, NULL);
  END IF;

  RETURN to_jsonb(v_new);
END;
$$;

ALTER FUNCTION "public"."admin_update_task_record"("p_id" bigint, "p_changes" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."approve_estimate"("p_estimate_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_staff_id integer;
  v_staff_name text;
  v_status text;
  v_approver_staff_id integer;
BEGIN
  SELECT id, name INTO v_staff_id, v_staff_name
    FROM office_staff WHERE auth_user_id = auth.uid();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION '担当者情報が見つかりません。';
  END IF;

  SELECT status, approver_staff_id INTO v_status, v_approver_staff_id
    FROM estimates WHERE id = p_estimate_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の見積が見つかりません。';
  END IF;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'この見積は承認依頼中ではないため承認できません。';
  END IF;
  IF v_approver_staff_id IS DISTINCT FROM v_staff_id THEN
    RAISE EXCEPTION '指名された承認者のみが承認できます。';
  END IF;

  PERFORM set_config('app.estimates_status_rpc', '1', true);
  UPDATE estimates
     SET status = 'approved',
         approved_by = v_staff_name,
         approved_at = now(),
         returned_reason = '',
         updated_at = now()
   WHERE id = p_estimate_id;
  PERFORM set_config('app.estimates_status_rpc', '0', true);
END;
$$;

ALTER FUNCTION "public"."approve_estimate"("p_estimate_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."approve_overtime"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_hours" numeric DEFAULT NULL::numeric, "p_expected_updated_at" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_row public."OvertimeApprovals";
  v_worker_id bigint;
  v_worker text;
  v_approver text;
  v_is_manager_app boolean;
BEGIN
  -- 承認の間に申請が書き換わらないようロックする
  SELECT * INTO v_row FROM public."OvertimeApprovals" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '残業申請が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_approver_worker_id, p_approver_name) e;
  -- 申請者が現場管理者なら管理者 1 番目が、それ以外なら職長が承認する（振り分けは承認する時点の設定で決まる）
  v_is_manager_app := public.is_site_manager_member(v_row.project_id, v_row.worker_name);
  IF NOT (public.is_office_or_admin()
          OR (COALESCE(public.current_staff_role() = 'worker', false)
              AND ((v_is_manager_app
                    AND public.is_site_manager_approver(v_row.project_id, v_worker_id, v_worker))
                OR (NOT v_is_manager_app
                    AND public.is_declared_foreman(v_row.project_id, v_worker_id, v_worker))))) THEN
    IF v_is_manager_app THEN
      RAISE EXCEPTION '現場管理者の残業を承認できるのは、この現場の現場管理者（1 番目）のみです。' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION '残業を承認できるのはこの現場の職長のみです。' USING ERRCODE = '42501';
  END IF;
  IF v_row.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'この残業申請は承認待ちではありません。' USING ERRCODE = '22023';
  END IF;
  -- 作業員（承認者）は、一覧で見た値を必ず渡す（20261120010000 以降の画面）。渡さない旧画面からは承認しない。
  -- 更新日時は、申請の行に更新日時が無い（NULL）ときだけ省いてよい
  IF NOT public.is_office_or_admin()
     AND (p_expected_hours IS NULL OR (p_expected_updated_at IS NULL AND v_row.updated_at IS NOT NULL)) THEN
    RAISE EXCEPTION '画面が古いため承認できません。作業日報の画面を開き直して（再読み込みして）から承認してください。'
      USING ERRCODE = '22023';
  END IF;
  -- 画面で見た値と違えば承認しない
  IF (p_expected_hours IS NOT NULL AND v_row.requested_hours IS DISTINCT FROM p_expected_hours)
     OR (p_expected_updated_at IS NOT NULL AND v_row.updated_at IS DISTINCT FROM p_expected_updated_at) THEN
    RAISE EXCEPTION '申請の内容が変わりました（残業 %h）。一覧を読み込み直してから承認してください。', v_row.requested_hours
      USING ERRCODE = 'PT409';
  END IF;
  v_approver := public._approver_name(p_approver_name);

  UPDATE public."OvertimeApprovals"
     SET status = 'approved',
         approved_by = v_approver,
         approved_at = now(),
         approved_hours = requested_hours,
         -- 自分の申請を自分で承認したときは知らせる必要がないので、確認済みにしておく
         acknowledged_at = CASE WHEN btrim(worker_name) = btrim(v_approver) THEN now() ELSE NULL END,
         updated_at = now()
   WHERE id = p_id;
END;
$$;

ALTER FUNCTION "public"."approve_overtime"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_hours" numeric, "p_expected_updated_at" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."approve_work_allowance"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_task_names" "text"[] DEFAULT NULL::"text"[], "p_expected_updated_at" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_row public."WorkAllowanceApprovals";
  v_worker_id bigint;
  v_worker text;
  v_approver text;
BEGIN
  SELECT * INTO v_row FROM public."WorkAllowanceApprovals" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '作業手当の申請が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_approver_worker_id, p_approver_name) e;
  IF NOT (public.is_office_or_admin()
          OR (COALESCE(public.current_staff_role() = 'worker', false)
              AND public.is_declared_foreman(v_row.project_id, v_worker_id, v_worker))) THEN
    RAISE EXCEPTION '作業手当を承認できるのはこの現場の職長のみです。' USING ERRCODE = '42501';
  END IF;
  IF v_row.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'この作業手当の申請は承認待ちではありません。' USING ERRCODE = '22023';
  END IF;
  -- 作業員（職長）は、一覧で見た値を必ず渡す（20261120010000 以降の画面）。渡さない旧画面からは承認しない。
  -- 更新日時は、申請の行に更新日時が無い（NULL。既定値は now() だが列は NULL を許す）ときだけ省いてよい
  -- （画面は NULL の更新日時を渡さないので、省けないとその申請は誰も承認できなくなる）
  IF NOT public.is_office_or_admin()
     AND (p_expected_task_names IS NULL OR (p_expected_updated_at IS NULL AND v_row.updated_at IS NOT NULL)) THEN
    RAISE EXCEPTION '画面が古いため承認できません。作業日報の画面を開き直して（再読み込みして）から承認してください。'
      USING ERRCODE = '22023';
  END IF;
  -- 画面で見た値と違えば承認しない（工種の時間が変わった保存も _sync_work_allowance_approval が updated_at を進める）
  IF (p_expected_task_names IS NOT NULL
        AND ARRAY(SELECT n FROM unnest(COALESCE(v_row.task_names, '{}')) n ORDER BY n)
            IS DISTINCT FROM ARRAY(SELECT n FROM unnest(p_expected_task_names) n ORDER BY n))
     OR (p_expected_updated_at IS NOT NULL AND v_row.updated_at IS DISTINCT FROM p_expected_updated_at) THEN
    RAISE EXCEPTION '申請の内容が変わりました。一覧を読み込み直してから承認してください。' USING ERRCODE = 'PT409';
  END IF;
  v_approver := public._approver_name(p_approver_name);

  UPDATE public."WorkAllowanceApprovals"
     SET status = 'approved',
         approved_by = v_approver,
         approved_at = now(),
         approved_task_names = task_names,
         acknowledged_at = CASE WHEN btrim(worker_name) = btrim(v_approver) THEN now() ELSE NULL END,
         updated_at = now()
   WHERE id = p_id;
END;
$$;

ALTER FUNCTION "public"."approve_work_allowance"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_task_names" "text"[], "p_expected_updated_at" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assert_can_delete_worker"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean DEFAULT false) RETURNS "public"."Workers"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller_role text;
  v_target "Workers"%ROWTYPE;
  v_linked_role text;
BEGIN
  SELECT role INTO v_caller_role FROM office_staff WHERE auth_user_id = p_caller;
  IF v_caller_role IS NULL OR v_caller_role NOT IN ('admin', 'system_admin', 'office') THEN
    RAISE EXCEPTION '作業員の削除には事務以上の権限が必要です。' USING ERRCODE = '42501';
  END IF;

  IF p_lock THEN
    SELECT * INTO v_target FROM "Workers" WHERE id = p_worker_id FOR UPDATE;
  ELSE
    SELECT * INTO v_target FROM "Workers" WHERE id = p_worker_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の作業員が見つかりません。' USING ERRCODE = 'P0002';
  END IF;

  IF v_target.auth_user_id IS NOT NULL THEN
    SELECT role INTO v_linked_role FROM office_staff WHERE auth_user_id = v_target.auth_user_id;
    IF v_linked_role IN ('admin', 'system_admin') AND v_caller_role <> 'system_admin' THEN
      RAISE EXCEPTION '管理者・システム管理者と共有のログインがある作業員は、システム管理者だけが削除できます。' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN v_target;
END;
$$;

ALTER FUNCTION "public"."assert_can_delete_worker"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assert_can_manage_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean DEFAULT false) RETURNS "public"."office_staff"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller_role text;
  v_target office_staff%ROWTYPE;
BEGIN
  SELECT role INTO v_caller_role FROM office_staff WHERE auth_user_id = p_caller;
  IF v_caller_role IS NULL OR v_caller_role NOT IN ('admin', 'system_admin') THEN
    RAISE EXCEPTION 'この操作には管理者権限が必要です。' USING ERRCODE = '42501';
  END IF;

  IF p_lock THEN
    SELECT * INTO v_target FROM office_staff WHERE id = p_staff_id FOR UPDATE;
  ELSE
    SELECT * INTO v_target FROM office_staff WHERE id = p_staff_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の担当者が見つかりません。' USING ERRCODE = 'P0002';
  END IF;

  IF v_target.role IN ('admin', 'system_admin') AND v_caller_role <> 'system_admin' THEN
    RAISE EXCEPTION '管理者・システム管理者のログインは、システム管理者だけが操作できます。' USING ERRCODE = '42501';
  END IF;

  RETURN v_target;
END;
$$;

ALTER FUNCTION "public"."assert_can_manage_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assert_can_manage_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean DEFAULT false) RETURNS "public"."Workers"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_caller_role text;
  v_target "Workers"%ROWTYPE;
  v_linked_role text;
BEGIN
  SELECT role INTO v_caller_role FROM office_staff WHERE auth_user_id = p_caller;
  IF v_caller_role IS NULL OR v_caller_role NOT IN ('admin', 'system_admin') THEN
    RAISE EXCEPTION 'この操作には管理者権限が必要です。' USING ERRCODE = '42501';
  END IF;

  IF p_lock THEN
    SELECT * INTO v_target FROM "Workers" WHERE id = p_worker_id FOR UPDATE;
  ELSE
    SELECT * INTO v_target FROM "Workers" WHERE id = p_worker_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の作業員が見つかりません。' USING ERRCODE = 'P0002';
  END IF;

  IF v_target.auth_user_id IS NOT NULL THEN
    SELECT role INTO v_linked_role FROM office_staff WHERE auth_user_id = v_target.auth_user_id;
    IF v_linked_role IN ('admin', 'system_admin') AND v_caller_role <> 'system_admin' THEN
      RAISE EXCEPTION '管理者・システム管理者と共有のログインは、システム管理者だけが操作できます。' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN v_target;
END;
$$;

ALTER FUNCTION "public"."assert_can_manage_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assert_can_merge_worker_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_lock" boolean DEFAULT false) RETURNS "public"."Workers"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
BEGIN
  v_target := public._assert_worker_mergeable(p_caller, p_worker_id, p_lock);
  PERFORM public._assert_staff_linkable(p_caller, p_staff_id, p_lock);
  RETURN v_target;
END;
$$;

ALTER FUNCTION "public"."assert_can_merge_worker_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_lock" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."calc_estimate_item_amount"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.item_type = 'item' AND NEW.amount IS NULL THEN
    IF NEW.quantity IS NOT NULL AND NEW.unit_price IS NOT NULL THEN
      NEW.amount := NEW.quantity * NEW.unit_price;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."calc_estimate_item_amount"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cancel_paid_leave"("p_request_id" bigint, "p_reason" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."cancel_paid_leave"("p_request_id" bigint, "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cancel_paid_leave_group"("p_worker_id" bigint, "p_worker_name" "text", "p_group_id" "uuid", "p_reason" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
  v_office boolean := public.is_office_or_admin();
  v_today date := public._today_jst();
  r record;
  v_withdrawn bigint[] := ARRAY[]::bigint[];
  v_withdrawn_approver bigint[] := ARRAY[]::bigint[];
  v_withdrawn_notified boolean[] := ARRAY[]::boolean[];
  v_cancelled bigint[] := ARRAY[]::bigint[];
  v_locked date[] := ARRAY[]::date[];
  v_reason text := COALESCE(NULLIF(btrim(p_reason), ''), 'まとめて取りやめた');
  s public.system_settings;
  v_name text;
  v_applicant_uid uuid;
  v_target record;
  v_ids bigint[];
  v_message text;
BEGIN
  SELECT t.worker_id, t.worker_name INTO v_worker_id, v_worker FROM public._leave_target_worker(p_worker_id, p_worker_name) t;
  IF p_group_id IS NULL OR NOT EXISTS (SELECT 1 FROM paid_leave_requests q WHERE q.group_id = p_group_id AND q.worker_id = v_worker_id) THEN
    RAISE EXCEPTION 'まとまりが見つかりません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));
  PERFORM set_config('app.paid_leave_batch', p_group_id::text, true);

  FOR r IN
    SELECT q.* FROM paid_leave_requests q
     WHERE q.group_id = p_group_id AND q.worker_id = v_worker_id AND q.status IN ('pending', 'approved')
     ORDER BY q.leave_date, q.id
     FOR UPDATE
  LOOP
    IF NOT v_office AND r.status = 'approved' AND r.leave_date <= v_today THEN
      v_locked := v_locked || r.leave_date;
      CONTINUE;
    END IF;
    IF r.status = 'pending' THEN
      v_withdrawn := v_withdrawn || r.id;
      v_withdrawn_approver := v_withdrawn_approver || COALESCE(public._paid_leave_current_approver(r.id), 0);
      v_withdrawn_notified := v_withdrawn_notified || public._paid_leave_was_notified('paid_leave_pending', r.id);
    ELSE
      v_cancelled := v_cancelled || r.id;
    END IF;
    IF r.assignment_id IS NOT NULL AND EXISTS (SELECT 1 FROM "Assignments" a WHERE a.id = r.assignment_id) THEN
      -- 同期トリガーが取り下げ・取り消しにする
      DELETE FROM "Assignments" WHERE id = r.assignment_id;
    ELSIF r.status = 'pending' THEN
      UPDATE paid_leave_requests SET status = 'withdrawn', current_step = NULL, decided_at = now(), assignment_id = NULL
       WHERE id = r.id;
    ELSE
      UPDATE paid_leave_requests SET status = 'cancelled', cancelled_by = auth.uid(), decided_at = now(), assignment_id = NULL
       WHERE id = r.id;
      DELETE FROM paid_leave_usages WHERE request_id = r.id;
    END IF;
  END LOOP;

  IF cardinality(v_withdrawn) = 0 AND cardinality(v_cancelled) = 0 THEN
    IF cardinality(v_locked) > 0 THEN
      RAISE EXCEPTION '承認済みの有給は、休む日の当日以後は取りやめられません。事務所に連絡してください。' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'このまとまりに、取りやめられる日はありません。' USING ERRCODE = '22023';
  END IF;

  UPDATE paid_leave_requests SET cancel_reason = v_reason, ended_by_removal = false
   WHERE id = ANY (v_withdrawn || v_cancelled);

  BEGIN
    SELECT * INTO s FROM public.system_settings WHERE id = 1;
    IF FOUND AND s.lineworks_enabled THEN
      SELECT btrim(w.name), w.auth_user_id INTO v_name, v_applicant_uid FROM "Workers" w WHERE w.id = v_worker_id;
      -- 承認待ちを知らせていた承認者へ（承認者ごとに 1 通。0 = 承認者なし → 事務・管理者）
      IF s.lineworks_notify_approval_pending THEN
        FOR v_target IN
          SELECT x.approver, array_agg(x.id ORDER BY x.id) AS ids
            FROM unnest(v_withdrawn, v_withdrawn_approver, v_withdrawn_notified) AS x(id, approver, notified)
           WHERE x.notified
           GROUP BY x.approver
        LOOP
          v_message := '【有給の申請が取り下げられました】' || E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_range_text(v_target.ids)
            || E'\n理由: ' || left(v_reason, 200) || E'\n承認は要りません。';
          IF v_target.approver <> 0 THEN
            PERFORM public._enqueue_paid_leave_to_worker('paid_leave_withdrawn', v_target.ids[1], v_target.approver, v_message);
          ELSE
            PERFORM public._enqueue_paid_leave_to_office('paid_leave_withdrawn', v_target.ids[1], v_message, v_worker_id);
          END IF;
        END LOOP;
      END IF;
      IF s.lineworks_notify_approval_result AND cardinality(v_cancelled) > 0 THEN
        IF v_applicant_uid IS NOT NULL AND auth.uid() = v_applicant_uid THEN
          -- 本人が取り消した → 承認した人たち（1 人 1 通）
          FOR v_target IN
            SELECT st.decided_by_worker_id AS approver, array_agg(DISTINCT st.request_id) AS ids
              FROM paid_leave_request_steps st
             WHERE st.request_id = ANY (v_cancelled) AND st.decision = 'approved'
               AND st.decided_by_worker_id IS NOT NULL AND st.decided_by_worker_id <> v_worker_id
             GROUP BY st.decided_by_worker_id
          LOOP
            SELECT array_agg(i ORDER BY i) INTO v_ids FROM unnest(v_target.ids) i;
            PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', v_ids[1], v_target.approver,
              '【承認した有給が取り消されました】' || E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_range_text(v_ids)
                || E'\n理由: ' || left(v_reason, 200));
          END LOOP;
        ELSE
          -- 事務・管理者・代理入力が取り消した → 本人
          PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', v_cancelled[1], v_worker_id,
            '【有給が取り消されました】' || E'\n' || public._paid_leave_range_text(v_cancelled)
              || E'\n理由: ' || left(v_reason, 200) || E'\n配置表からも消えました。');
        END IF;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
  END;

  RETURN jsonb_build_object('withdrawn', cardinality(v_withdrawn), 'cancelled', cardinality(v_cancelled),
                            'locked_dates', to_jsonb(v_locked));
END;
$$;

ALTER FUNCTION "public"."cancel_paid_leave_group"("p_worker_id" bigint, "p_worker_name" "text", "p_group_id" "uuid", "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_department_integrity"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_cursor bigint := NEW.parent_id;
  v_depth  integer := 0;
BEGIN
  NEW.updated_at := now();

  -- 親の確認は、作るときと親を変えたときだけ（名前の変更や、部署長の削除による SET NULL では見ない）
  IF NEW.parent_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
    -- 2 人が同時に親を付け替えて循環しないよう、木の付け替えを 1 つずつにする
    PERFORM pg_advisory_xact_lock(hashtext('public.departments.parent_id'));
    IF NOT EXISTS (SELECT 1 FROM departments d WHERE d.id = NEW.parent_id AND d.is_active) THEN
      RAISE EXCEPTION '廃止した部署の下には置けません。';
    END IF;
    -- 親をたどって自分に戻ったら循環
    WHILE v_cursor IS NOT NULL LOOP
      IF v_cursor = NEW.id THEN
        RAISE EXCEPTION '部署の親子が循環します（自分の下の部署を親にはできません）。';
      END IF;
      v_depth := v_depth + 1;
      IF v_depth > 50 THEN
        RAISE EXCEPTION '部署の階層が深すぎます。';
      END IF;
      SELECT d.parent_id INTO v_cursor FROM departments d WHERE d.id = v_cursor;
    END LOOP;
  END IF;

  IF NEW.head_worker_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM "Workers" w WHERE w.id = NEW.head_worker_id AND w.subcontractor_id IS NOT NULL) THEN
    RAISE EXCEPTION '下請けの作業員は部署長にできません。';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.is_active AND NOT NEW.is_active THEN
    IF EXISTS (SELECT 1 FROM departments d WHERE d.parent_id = NEW.id AND d.is_active) THEN
      RAISE EXCEPTION '下に部署がある部署は廃止できません。先に下の部署を移すか廃止してください。';
    END IF;
    IF EXISTS (SELECT 1 FROM "Workers" w
                WHERE w.department_id = NEW.id AND NOT public.is_resigned(w.resignation_date::text)) THEN
      RAISE EXCEPTION '所属している社員がいる部署は廃止できません。先に社員を別の部署へ移してください。';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."check_department_integrity"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_worker_department"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.department_id IS NOT NULL
     AND NEW.department_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.department_id END)
     AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.id = NEW.department_id AND d.is_active) THEN
    RAISE EXCEPTION '廃止した部署には所属させられません。';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."check_worker_department"() OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."notification_outbox" (
    "id" bigint NOT NULL,
    "kind" "text" NOT NULL,
    "source_table" "text" NOT NULL,
    "source_id" bigint NOT NULL,
    "recipient_type" "text" NOT NULL,
    "recipient_id" bigint NOT NULL,
    "message" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "last_error" "text",
    "last_attempt_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "sent_at" timestamp with time zone,
    CONSTRAINT "notification_outbox_kind_check" CHECK (("kind" = ANY (ARRAY['overtime_pending'::"text", 'allowance_pending'::"text", 'overtime_approved'::"text", 'allowance_approved'::"text", 'estimate_pending'::"text", 'estimate_approved'::"text", 'estimate_returned'::"text", 'cert_expiry'::"text", 'paid_leave_pending'::"text", 'paid_leave_approved'::"text", 'paid_leave_rejected'::"text", 'paid_leave_cancelled'::"text", 'paid_leave_reminder'::"text", 'paid_leave_withdrawn'::"text"]))),
    CONSTRAINT "notification_outbox_recipient_type_check" CHECK (("recipient_type" = ANY (ARRAY['worker'::"text", 'staff'::"text"]))),
    CONSTRAINT "notification_outbox_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'sending'::"text", 'sent'::"text", 'failed'::"text", 'no_recipient'::"text", 'disabled'::"text"])))
);

ALTER TABLE "public"."notification_outbox" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."claim_notification_outbox"("p_limit" integer DEFAULT 200) RETURNS SETOF "public"."notification_outbox"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  UPDATE public.notification_outbox o
     SET status = 'sending', attempts = o.attempts + 1, last_attempt_at = now()
   WHERE o.id IN (
     SELECT id FROM public.notification_outbox
      WHERE status = 'pending'
         OR (status = 'failed'  AND attempts < 3 AND last_attempt_at < now() - interval '4 minutes')
         OR (status = 'sending' AND attempts < 3 AND last_attempt_at < now() - interval '10 minutes')
      ORDER BY id
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING o.*;
$$;

ALTER FUNCTION "public"."claim_notification_outbox"("p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."confirm_subcontract_contract"("p_contract_id" "uuid", "p_unit_price" numeric) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_contract public."SubcontractContracts"%ROWTYPE;
  v_count integer;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '契約を確定する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF p_unit_price IS NULL OR p_unit_price < 0 THEN
    RAISE EXCEPTION '単価が不正です。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_contract FROM public."SubcontractContracts" WHERE id = p_contract_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '契約が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  IF v_contract.type <> '常用' THEN
    RAISE EXCEPTION '常用の契約だけ確定できます。' USING ERRCODE = '22023';
  END IF;

  UPDATE public."SubcontractContracts"
     SET unit_price = p_unit_price, needs_review = false
   WHERE id = p_contract_id;

  UPDATE public."SubcontractorRecords" r
     SET unit_price = p_unit_price
   WHERE r.project_id = v_contract.project_id
     AND r.subcontractor_id = v_contract.subcontractor_id
     AND COALESCE(r.unit_price, 0) = 0
     AND NOT public._subcontractor_in_ukeoi(r.project_id::bigint, r.subcontractor_id, r.date);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN v_count;
END;
$$;

ALTER FUNCTION "public"."confirm_subcontract_contract"("p_contract_id" "uuid", "p_unit_price" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."count_assignment_paid_leave_days"("p_worker_id" bigint, "p_from" "date", "p_to" "date") RETURNS numeric
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."count_assignment_paid_leave_days"("p_worker_id" bigint, "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."count_unread_password_change_logs"() RETURNS integer
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_last timestamptz;
BEGIN
  IF NOT public.is_system_admin() THEN
    RETURN 0;
  END IF;

  SELECT last_read_at INTO v_last
  FROM password_change_log_reads WHERE auth_user_id = auth.uid();

  RETURN (
    SELECT count(*)::integer FROM password_change_logs
    WHERE v_last IS NULL OR created_at > v_last
  );
END;
$$;

ALTER FUNCTION "public"."count_unread_password_change_logs"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."current_employee_id"() RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(
    (SELECT w.id
       FROM office_staff s
       JOIN "Workers" w ON w.id = s.worker_id
      WHERE auth.uid() IS NOT NULL
        AND s.auth_user_id = auth.uid()
        AND w.subcontractor_id IS NULL
        AND NOT public.is_resigned(w.resignation_date::text)
      LIMIT 1),
    (SELECT w.id FROM "Workers" w
      WHERE w.id = public.current_worker_id()
        AND w.subcontractor_id IS NULL)
  );
$$;

ALTER FUNCTION "public"."current_employee_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."current_staff_role"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(
    (SELECT role FROM office_staff WHERE auth_user_id = auth.uid() LIMIT 1),
    (SELECT 'worker'::text FROM "Workers" w
      WHERE w.auth_user_id = auth.uid() AND NOT public.is_resigned(w.resignation_date::text) LIMIT 1),
    'none'
  );
$$;

ALTER FUNCTION "public"."current_staff_role"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."current_worker_id"() RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT w.id FROM "Workers" w
   WHERE auth.uid() IS NOT NULL
     AND w.auth_user_id = auth.uid()
     AND NOT public.is_resigned(w.resignation_date::text);
$$;

ALTER FUNCTION "public"."current_worker_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."current_worker_name"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT NULLIF(btrim(w.name), '') FROM "Workers" w WHERE w.id = public.current_worker_id();
$$;

ALTER FUNCTION "public"."current_worker_name"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."decide_paid_leave"("p_request_id" bigint, "p_decision" "text", "p_comment" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."decide_paid_leave"("p_request_id" bigint, "p_decision" "text", "p_comment" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."decide_paid_leave_group"("p_group_id" "uuid", "p_decision" "text", "p_comment" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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
BEGIN
  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'まとまりが見つかりません。' USING ERRCODE = '22023';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '承認か却下を選んでください。' USING ERRCODE = '22023';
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
    CONTINUE WHEN NOT ((r.approver_active AND v_me IS NOT NULL AND v_me = r.approver_worker_id)
                       OR (NOT r.approver_active AND v_office));
    v_worker := r.worker_id;
    v_result := public.decide_paid_leave(r.id, p_decision, v_comment);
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

ALTER FUNCTION "public"."decide_paid_leave_group"("p_group_id" "uuid", "p_decision" "text", "p_comment" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_paid_leave_adjustment"("p_adjustment_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."delete_paid_leave_adjustment"("p_adjustment_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_paid_leave_events"("p_ids" bigint[]) RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."delete_paid_leave_events"("p_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_paid_leave_grant"("p_grant_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."delete_paid_leave_grant"("p_grant_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_project"("p_project_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '現場を削除する権限がありません。' USING ERRCODE = '42501';
  END IF;

  -- ON DELETE NO ACTION の参照を先に外す（他は CASCADE で消える）
  DELETE FROM public."Assignments" WHERE "projectId" = p_project_id;
  DELETE FROM public."TaskRecords" WHERE project_id = p_project_id;
  DELETE FROM public."ProjectTasks" WHERE "projectId" = p_project_id;
  -- ゴミ箱の見積も含めて紐付けを外す（RLS では削除済み見積を更新できないため RPC で行う）
  UPDATE public.estimates SET project_id = NULL WHERE project_id = p_project_id;

  DELETE FROM public."Projects" WHERE id = p_project_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '現場が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

ALTER FUNCTION "public"."delete_project"("p_project_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_staff_with_login"("p_caller" "uuid", "p_staff_id" bigint) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target office_staff%ROWTYPE;
BEGIN
  v_target := public.assert_can_manage_staff_login(p_caller, p_staff_id, true);
  IF v_target.auth_user_id = p_caller THEN
    RAISE EXCEPTION '自分自身は削除できません。' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.bypass_staff_protect_trigger', 'on', true);
  DELETE FROM office_staff WHERE id = p_staff_id;
  PERFORM set_config('app.bypass_staff_protect_trigger', 'off', true);

  RETURN v_target.auth_user_id;
END;
$$;

ALTER FUNCTION "public"."delete_staff_with_login"("p_caller" "uuid", "p_staff_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_worker_project_day"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_worker text;
BEGIN
  IF NOT (public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false)) THEN
    RAISE EXCEPTION '日報を削除する権限がありません。' USING ERRCODE = '42501';
  END IF;
  SELECT e.worker_name INTO v_worker FROM public._effective_worker(NULL, p_worker_name) e;
  IF v_worker IS NULL OR p_project_id IS NULL OR p_date IS NULL THEN
    RAISE EXCEPTION '削除する日報の指定が不正です。' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public."TaskRecords"
   WHERE project_id = p_project_id AND worker_name = v_worker AND date = p_date;
  DELETE FROM public."WorkerDailyDepartures"
   WHERE project_id = p_project_id AND worker_name = v_worker AND date = p_date;
  DELETE FROM public."OvertimeApprovals"
   WHERE project_id = p_project_id AND worker_name = v_worker AND date = p_date;
  DELETE FROM public."WorkAllowanceApprovals"
   WHERE project_id = p_project_id AND worker_name = v_worker AND date = p_date;
END;
$$;

ALTER FUNCTION "public"."delete_worker_project_day"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."delete_worker_with_login"("p_caller" "uuid", "p_worker_id" bigint) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
BEGIN
  v_target := public.assert_can_delete_worker(p_caller, p_worker_id, true);
  IF v_target.auth_user_id = p_caller THEN
    RAISE EXCEPTION '自分自身は削除できません。' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.bypass_worker_protect_trigger', 'on', true);
  DELETE FROM "Workers" WHERE id = p_worker_id;
  PERFORM set_config('app.bypass_worker_protect_trigger', 'off', true);

  RETURN v_target.auth_user_id;
END;
$$;

ALTER FUNCTION "public"."delete_worker_with_login"("p_caller" "uuid", "p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."disable_schedule_share"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
    IF NOT coalesce(public.is_admin(), false) THEN
        RAISE EXCEPTION 'permission denied';
    END IF;
    UPDATE public.schedule_share SET token = NULL, updated_at = now() WHERE id = 1;
END;
$$;

ALTER FUNCTION "public"."disable_schedule_share"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_my_login_id"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT public.login_id_from_email(email) FROM auth.users WHERE id = auth.uid();
$$;

ALTER FUNCTION "public"."get_my_login_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_my_worker"() RETURNS TABLE("id" bigint, "name" "text", "worker_type" "text", "display_order" integer)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT w.id, w.name::text, w.worker_type::text, w.display_order::integer
    FROM "Workers" w
   WHERE w.id = public.current_worker_id();
$$;

ALTER FUNCTION "public"."get_my_worker"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_next_estimate_seq"("date_prefix" "text") RETURNS "text"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  max_seq int4;
BEGIN
  SELECT COALESCE(MAX(CAST(split_part(estimate_number, '-', 2) AS int4)), 0) + 1
  INTO max_seq
  FROM public.estimates
  WHERE estimate_number LIKE date_prefix || '-%'
    AND split_part(estimate_number, '-', 2) ~ '^[0-9]{1,9}$';

  RETURN lpad(max_seq::text, 4, '0');
END;
$_$;

ALTER FUNCTION "public"."get_next_estimate_seq"("date_prefix" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_office_staff_emails"() RETURNS TABLE("staff_id" bigint, "email" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT s.id, u.email::text
  FROM office_staff s
  JOIN auth.users u ON u.id = s.auth_user_id
  WHERE is_admin();
$$;

ALTER FUNCTION "public"."get_office_staff_emails"() OWNER TO "postgres";

COMMENT ON FUNCTION "public"."get_office_staff_emails"() IS '招待済み担当者のログイン用メールアドレス一覧（管理者のみ。管理者以外は0件）';

CREATE OR REPLACE FUNCTION "public"."get_office_staff_login_ids"() RETURNS TABLE("staff_id" bigint, "login_id" "text", "legacy_email" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT s.id,
         public.login_id_from_email(u.email),
         CASE WHEN public.login_id_from_email(u.email) IS NULL THEN u.email::text END
  FROM office_staff s
  JOIN auth.users u ON u.id = s.auth_user_id
  WHERE is_admin();
$$;

ALTER FUNCTION "public"."get_office_staff_login_ids"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_leave_approval_queue"() RETURNS TABLE("request_id" bigint, "worker_id" bigint, "worker_name" "text", "leave_date" "date", "part" "text", "days" numeric, "source" "text", "step" integer, "step_count" integer, "insufficient_balance" boolean, "reason" "text", "available_days" numeric, "created_at" timestamp with time zone, "proxy" boolean, "requested_by_name" "text", "group_id" "uuid")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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
         NOT COALESCE(s.approver_worker_id = v_me AND NOT public.is_resigned(a.resignation_date::text), false),
         r.requested_by_name,
         r.group_id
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

ALTER FUNCTION "public"."get_paid_leave_approval_queue"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_leave_available"("p_date" "date", "p_worker_id" bigint DEFAULT NULL::bigint) RETURNS numeric
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."get_paid_leave_available"("p_date" "date", "p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_leave_balances"("p_worker_id" bigint DEFAULT NULL::bigint, "p_on" "date" DEFAULT NULL::"date") RETURNS TABLE("grant_id" bigint, "worker_id" bigint, "grant_date" "date", "expires_on" "date", "granted_days" numeric, "adjusted_days" numeric, "used_days" numeric, "remaining_days" numeric, "state" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."get_paid_leave_balances"("p_worker_id" bigint, "p_on" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_leave_feed"("p_days" integer DEFAULT 30) RETURNS TABLE("id" bigint, "kind" "text", "occurred_at" timestamp with time zone, "request_id" bigint, "group_id" "uuid", "worker_id" bigint, "worker_name" "text", "leave_date" "date", "part" "text", "decided_by_name" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT e.id, e.kind, e.occurred_at, r.id, r.group_id, r.worker_id, btrim(w.name), r.leave_date, r.part,
         btrim(d.name)
    FROM public.paid_leave_events e
    JOIN public.paid_leave_requests r ON r.id = e.request_id
    LEFT JOIN public."Workers" w ON w.id = r.worker_id
    LEFT JOIN public."Workers" d ON d.id = e.decided_by_worker_id
   WHERE e.occurred_at >= now() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 30), 1), 366))
   ORDER BY e.occurred_at DESC, r.leave_date, e.id;
$$;

ALTER FUNCTION "public"."get_paid_leave_feed"("p_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_leave_form_data"("p_request_ids" bigint[]) RETURNS TABLE("request_id" bigint, "worker_id" bigint, "worker_name" "text", "department_id" bigint, "step" integer, "decided_by_name" "text")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_office boolean := public.is_office_or_admin();
  v_me bigint := public.current_employee_id();
BEGIN
  RETURN QUERY
  SELECT r.id, r.worker_id, btrim(w.name), w.department_id, s.step,
         CASE WHEN s.decision IS NULL THEN NULL
              ELSE COALESCE(
                (SELECT btrim(dw.name) FROM "Workers" dw WHERE dw.id = s.decided_by_worker_id),
                (SELECT btrim(st.name) FROM office_staff st WHERE st.auth_user_id = s.decided_by ORDER BY st.id LIMIT 1))
         END
    FROM paid_leave_requests r
    JOIN "Workers" w ON w.id = r.worker_id
    JOIN paid_leave_request_steps s ON s.request_id = r.id
   WHERE r.id = ANY (COALESCE(p_request_ids, ARRAY[]::bigint[]))
     AND (v_office OR r.worker_id = v_me OR public._is_paid_leave_approver(r.id))
   ORDER BY r.id, s.step;
END;
$$;

ALTER FUNCTION "public"."get_paid_leave_form_data"("p_request_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_leave_obligations"("p_on" "date" DEFAULT NULL::"date") RETURNS TABLE("worker_id" bigint, "grant_id" bigint, "grant_date" "date", "deadline" "date", "granted_days" numeric, "taken_days" numeric, "shortfall_days" numeric)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."get_paid_leave_obligations"("p_on" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_project_cost_summaries"("p_project_ids" bigint[]) RETURNS TABLE("project_id" bigint, "items" "jsonb", "subcontractor_cost" numeric, "travel_hours" numeric)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."get_project_cost_summaries"("p_project_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_project_delete_impact"("p_project_id" bigint) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '現場を削除する権限がありません。' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'task_records',             (SELECT count(*) FROM public."TaskRecords" WHERE project_id = p_project_id),
    'assignments',              (SELECT count(*) FROM public."Assignments" WHERE "projectId" = p_project_id),
    'project_tasks',            (SELECT count(*) FROM public."ProjectTasks" WHERE "projectId" = p_project_id),
    'overtime_approvals',       (SELECT count(*) FROM public."OvertimeApprovals" WHERE project_id = p_project_id),
    'work_allowance_approvals', (SELECT count(*) FROM public."WorkAllowanceApprovals" WHERE project_id = p_project_id),
    'subcontractor_records',    (SELECT count(*) FROM public."SubcontractorRecords" WHERE project_id = p_project_id),
    'subcontract_contracts',    (SELECT count(*) FROM public."SubcontractContracts" WHERE project_id = p_project_id),
    'worker_daily_departures',  (SELECT count(*) FROM public."WorkerDailyDepartures" WHERE project_id = p_project_id),
    'assignment_cell_comments', (SELECT count(*) FROM public."AssignmentCellComments" WHERE project_id = p_project_id),
    'project_suspensions',      (SELECT count(*) FROM public."ProjectSuspensions" WHERE project_id = p_project_id),
    'linked_estimates',         (SELECT count(*) FROM public.estimates WHERE project_id = p_project_id),
    'linked_purchase_records',  (SELECT count(*) FROM public."PurchaseRecords" WHERE project_id = p_project_id),
    'linked_supplier_ledger_entries', (SELECT count(*) FROM public."SupplierLedgerEntries" WHERE project_id = p_project_id)
  );
END;
$$;

ALTER FUNCTION "public"."get_project_delete_impact"("p_project_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_project_ninku_summary"("p_as_of" "date", "p_project_ids" bigint[] DEFAULT NULL::bigint[]) RETURNS TABLE("project_id" bigint, "consumed_ninku" numeric, "target_ninku" integer)
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
    WITH target_days AS (
        -- 対象の現場に配置のある「作業員×日」。均等割りの分母は、その日の全現場の配置から数える
        SELECT DISTINCT a."workerId" AS worker_id, a.date
        FROM public."Assignments" a
        WHERE a."projectId" IS NOT NULL
          AND a."workerId" IS NOT NULL
          AND NOT public.is_subcontractor_worker(a."workerId")
          AND a.date <= p_as_of
          AND (p_project_ids IS NULL OR a."projectId" = ANY (p_project_ids))
    ),
    day_assign AS (
        -- 同じ作業員・同じ日・同じ現場の重複配置は1件として扱う
        SELECT DISTINCT a."workerId" AS worker_id, a.date, a."projectId" AS project_id
        FROM public."Assignments" a
        JOIN target_days t ON t.worker_id = a."workerId" AND t.date = a.date
        WHERE a."projectId" IS NOT NULL
          AND NOT public.is_subcontractor_worker(a."workerId")
    ),
    consumed AS (
        SELECT s.project_id, sum(s.share) AS ninku
        FROM (
            SELECT d.project_id,
                   1.0 / count(*) OVER (PARTITION BY d.worker_id, d.date) AS share
            FROM day_assign d
        ) s
        WHERE p_project_ids IS NULL OR s.project_id = ANY (p_project_ids)
        GROUP BY s.project_id
    )
    SELECT p.id,
           coalesce(c.ninku, 0)::numeric,
           p.assignment_target_ninku
    FROM public.projects_directory p
    LEFT JOIN consumed c ON c.project_id = p.id
    WHERE (p_project_ids IS NULL OR p.id = ANY (p_project_ids))
      AND (c.ninku IS NOT NULL OR p.assignment_target_ninku IS NOT NULL);
$$;

ALTER FUNCTION "public"."get_project_ninku_summary"("p_as_of" "date", "p_project_ids" bigint[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_public_schedule"("p_key" "text", "p_start" "date", "p_end" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
    v_token text;
BEGIN
    SELECT token INTO v_token FROM public.schedule_share WHERE id = 1;
    IF v_token IS NULL OR p_key IS NULL OR length(p_key) = 0 OR p_key <> v_token THEN
        RAISE EXCEPTION 'invalid share key' USING ERRCODE = '28000';
    END IF;
    IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end - p_start > 62 THEN
        RAISE EXCEPTION 'invalid date range';
    END IF;

    RETURN jsonb_build_object(
        'workers', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'display_order', w.display_order)
                             ORDER BY w.display_order NULLS LAST, w.id)
            FROM public."Workers" w
            WHERE w.name IS NOT NULL AND btrim(w.name) <> ''
              AND w.show_in_assignment IS NOT FALSE
              AND w.resignation_date IS NULL
        ), '[]'::jsonb),
        'assignments', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'workerId', a."workerId", 'date', a.date, 'projectId', a."projectId",
                       'title', a.title, 'assignment_order', a.assignment_order)
                             ORDER BY a.date, a.assignment_order NULLS LAST, a.id)
            FROM public."Assignments" a
            WHERE a.date BETWEEN p_start AND p_end
        ), '[]'::jsonb),
        'projects', coalesce((
            WITH bar AS (
                -- バー対象の現場と、その並び位置（管理画面の配置表と同じ規則）
                SELECT p.id,
                       (row_number() OVER (ORDER BY p.display_order NULLS LAST, p.created_at) - 1) AS bar_index
                FROM public."Projects" p
                WHERE p.status IN ('予定', '施工中')
                  AND coalesce(p.name, '') NOT IN ('【会社】有給', '有給', '【有給】')
            ),
            used AS (
                SELECT DISTINCT a."projectId" AS id
                FROM public."Assignments" a
                WHERE a.date BETWEEN p_start AND p_end AND a."projectId" IS NOT NULL
            )
            SELECT jsonb_agg(jsonb_build_object(
                       'id', p.id, 'name', p.name, 'short_name', p.short_name,
                       'startDate', p."startDate", 'endDate', p."endDate",
                       'bar_color', p.bar_color, 'status', p.status,
                       'display_order', p.display_order, 'bar_index', b.bar_index)
                             ORDER BY p.display_order NULLS LAST, p.created_at)
            FROM public."Projects" p
            LEFT JOIN bar b ON b.id = p.id
            WHERE (b.id IS NOT NULL
                   AND p."startDate" IS NOT NULL AND p."endDate" IS NOT NULL
                   AND p."startDate" <= p_end AND p."endDate" >= p_start)
               OR p.id IN (SELECT id FROM used)
        ), '[]'::jsonb),
        'holidays', coalesce((
            SELECT jsonb_agg(jsonb_build_object('date', h.date, 'description', h.description) ORDER BY h.date)
            FROM public."CompanyHolidays" h
            WHERE h.date BETWEEN p_start AND p_end
        ), '[]'::jsonb)
    );
END;
$$;

ALTER FUNCTION "public"."get_public_schedule"("p_key" "text", "p_start" "date", "p_end" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_substitute_holiday_candidates"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date") RETURNS TABLE("work_date" "date", "remaining" numeric)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
BEGIN
  IF NOT (public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false)) THEN
    RAISE EXCEPTION '振替元を確認する権限がありません。' USING ERRCODE = '42501';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_worker_id, p_worker_name) e;
  -- 日報は名前、休みの行は ID で引くため、ID と名前が同じ人かを確かめる
  IF v_worker_id IS NULL OR v_worker IS NULL OR p_date IS NULL
     OR NOT public.is_declared_worker(v_worker_id, v_worker) THEN
    RAISE EXCEPTION '作業員の指定が不正です。' USING ERRCODE = '22023';
  END IF;

  -- 候補は休みを取る日の前後 1 年の休業日（日曜・会社カレンダーの休日）に限る
  RETURN QUERY
  WITH work_days AS (
    SELECT DISTINCT tr.date AS d
      FROM "TaskRecords" tr
     WHERE tr.worker_name = v_worker
       AND tr.date BETWEEN p_date - 365 AND p_date + 365
       AND tr.date <> p_date
       AND (extract(dow FROM tr.date) = 0 OR EXISTS (
             SELECT 1 FROM "CompanyHolidays" ch
              WHERE ch.date = tr.date
                AND (ch.description IS NULL OR btrim(ch.description) IN ('', '休日'))
           ))
  ), used AS (
    SELECT a.substitute_for_date AS d, sum(public._leave_weight(a.title)) AS w
      FROM "Assignments" a
     WHERE a."workerId" = v_worker_id
       AND a.substitute_for_date IS NOT NULL
       AND a.date IS DISTINCT FROM p_date
     GROUP BY a.substitute_for_date
  )
  SELECT wd.d, (1.0 - COALESCE(u.w, 0))::numeric
    FROM work_days wd
    LEFT JOIN used u ON u.d = wd.d
   WHERE 1.0 - COALESCE(u.w, 0) > 0
   ORDER BY wd.d DESC;
END;
$$;

ALTER FUNCTION "public"."get_substitute_holiday_candidates"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_task_record_presence"("p_start" "date", "p_end" "date") RETURNS TABLE("project_id" bigint, "worker_name" "text", "date" "date")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NOT (public.is_office_or_admin() OR public.is_personal_worker()) THEN
    RAISE EXCEPTION '実績を参照する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start OR p_end - p_start > 62 THEN
    RAISE EXCEPTION '期間の指定が不正です。' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT DISTINCT t.project_id, t.worker_name, t.date
      FROM "TaskRecords" t
     WHERE t.date BETWEEN p_start AND p_end;
END;
$$;

ALTER FUNCTION "public"."get_task_record_presence"("p_start" "date", "p_end" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_worker_login_ids"() RETURNS TABLE("worker_id" bigint, "login_id" "text", "linked_staff_id" bigint, "banned" boolean)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT w.id,
         public.login_id_from_email(u.email),
         s.id,
         COALESCE(u.banned_until > now(), false)
    FROM "Workers" w
    JOIN auth.users u ON u.id = w.auth_user_id
    LEFT JOIN office_staff s ON s.auth_user_id = w.auth_user_id
   WHERE is_admin();
$$;

ALTER FUNCTION "public"."get_worker_login_ids"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM office_staff
    WHERE auth_user_id = auth.uid() AND role IN ('admin', 'system_admin')
  );
$$;

ALTER FUNCTION "public"."is_admin"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_approver_staff"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM office_staff
    WHERE auth_user_id = auth.uid() AND is_approver = true
  );
$$;

ALTER FUNCTION "public"."is_approver_staff"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_declared_foreman"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT public.is_declared_worker(p_worker_id, p_worker_name)
     AND public.is_project_foreman(p_project_id, p_worker_id);
$$;

ALTER FUNCTION "public"."is_declared_foreman"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_declared_worker"("p_worker_id" bigint, "p_worker_name" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT p_worker_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public."Workers"
     WHERE id = p_worker_id AND btrim(name) = btrim(p_worker_name)
  );
$$;

ALTER FUNCTION "public"."is_declared_worker"("p_worker_id" bigint, "p_worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_office_or_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(public.is_admin() OR public.current_staff_role() = 'office', false);
$$;

ALTER FUNCTION "public"."is_office_or_admin"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_personal_worker"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT NOT EXISTS (SELECT 1 FROM office_staff WHERE auth_user_id = auth.uid())
     AND public.current_worker_id() IS NOT NULL;
$$;

ALTER FUNCTION "public"."is_personal_worker"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_project_foreman"("p_project_id" bigint, "p_worker_id" bigint) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT p_worker_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public."Projects" WHERE id = p_project_id AND foreman_worker_id = p_worker_id
  );
$$;

ALTER FUNCTION "public"."is_project_foreman"("p_project_id" bigint, "p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_resigned"("p_resignation_date" "text") RETURNS boolean
    LANGUAGE "sql" STABLE
    AS $$
  SELECT NULLIF(btrim(p_resignation_date), '') IS NOT NULL
     AND NULLIF(btrim(p_resignation_date), '')::date <= (now() AT TIME ZONE 'Asia/Tokyo')::date;
$$;

ALTER FUNCTION "public"."is_resigned"("p_resignation_date" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_site_manager_approver"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT public.is_declared_worker(p_worker_id, p_worker_name)
     AND EXISTS (
       SELECT 1 FROM public."Projects"
        WHERE id = p_project_id AND site_manager_1_worker_id = p_worker_id
     );
$$;

ALTER FUNCTION "public"."is_site_manager_approver"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_site_manager_member"("p_project_id" bigint, "p_worker_name" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public."Projects" p
      JOIN public."Workers" w
        ON w.id IN (p.site_manager_1_worker_id, p.site_manager_2_worker_id,
                    p.site_manager_3_worker_id, p.site_manager_4_worker_id)
     WHERE p.id = p_project_id
       AND btrim(w.name) = btrim(p_worker_name)
  );
$$;

ALTER FUNCTION "public"."is_site_manager_member"("p_project_id" bigint, "p_worker_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_staff"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM office_staff
    WHERE auth_user_id = auth.uid()
  );
$$;

ALTER FUNCTION "public"."is_staff"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_subcontractor_worker"("p_worker_id" bigint) RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public."Workers" w WHERE w.id = p_worker_id AND w.subcontractor_id IS NOT NULL);
$$;

ALTER FUNCTION "public"."is_subcontractor_worker"("p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_system_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM office_staff
    WHERE auth_user_id = auth.uid() AND role = 'system_admin'
  );
$$;

ALTER FUNCTION "public"."is_system_admin"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."link_office_staff_auth_user"("p_staff_id" bigint, "p_auth_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  PERFORM set_config('app.bypass_staff_protect_trigger', 'on', true);

  UPDATE office_staff
  SET auth_user_id = p_auth_user_id
  WHERE id = p_staff_id
    AND auth_user_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の担当者が見つからないか、既に招待済みです。';
  END IF;
END;
$$;

ALTER FUNCTION "public"."link_office_staff_auth_user"("p_staff_id" bigint, "p_auth_user_id" "uuid") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."link_office_staff_auth_user"("p_staff_id" bigint, "p_auth_user_id" "uuid") IS 'invite-staff Edge Function 専用。招待成功時に auth_user_id を紐付ける。管理者チェックはEdge Function側で実施済み。トランザクションローカルフラグでトリガーの管理者チェックのみ一時的にスキップする。';

CREATE OR REPLACE FUNCTION "public"."link_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_auth_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target office_staff%ROWTYPE;
BEGIN
  v_target := public.assert_can_manage_staff_login(p_caller, p_staff_id, true);
  IF v_target.auth_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'この担当者には既にログインがあります。' USING ERRCODE = '23505';
  END IF;

  PERFORM set_config('app.bypass_staff_protect_trigger', 'on', true);
  UPDATE office_staff SET auth_user_id = p_auth_user_id WHERE id = p_staff_id;
  PERFORM set_config('app.bypass_staff_protect_trigger', 'off', true);

  PERFORM public.sync_password_fingerprint(p_auth_user_id);
END;
$$;

ALTER FUNCTION "public"."link_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_auth_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."link_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_auth_user_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
BEGIN
  v_target := public.assert_can_manage_worker_login(p_caller, p_worker_id, true);
  IF v_target.auth_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'この作業員には既にログインがあります。' USING ERRCODE = '23505';
  END IF;

  PERFORM set_config('app.bypass_worker_protect_trigger', 'on', true);
  UPDATE "Workers" SET auth_user_id = p_auth_user_id WHERE id = p_worker_id;
  PERFORM set_config('app.bypass_worker_protect_trigger', 'off', true);

  PERFORM public.sync_password_fingerprint(p_auth_user_id);
END;
$$;

ALTER FUNCTION "public"."link_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_auth_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."link_worker_to_staff_login"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
  v_staff office_staff%ROWTYPE;
BEGIN
  v_target := public.assert_can_manage_worker_login(p_caller, p_worker_id, true);
  IF v_target.auth_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'この作業員には既にログインがあります。' USING ERRCODE = '23505';
  END IF;

  v_staff := public._assert_staff_linkable(p_caller, p_staff_id, true);

  PERFORM set_config('app.bypass_worker_protect_trigger', 'on', true);
  UPDATE "Workers" SET auth_user_id = v_staff.auth_user_id WHERE id = p_worker_id;
  PERFORM set_config('app.bypass_worker_protect_trigger', 'off', true);
END;
$$;

ALTER FUNCTION "public"."link_worker_to_staff_login"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_admin_password_reset"("p_caller" "uuid", "p_staff_id" bigint, "p_user_agent" "text" DEFAULT NULL::"text", "p_ip_address" "text" DEFAULT NULL::"text", "p_forwarded_for" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target office_staff%ROWTYPE;
  v_operator office_staff%ROWTYPE;
  v_email text;
BEGIN
  v_target := public.assert_can_manage_staff_login(p_caller, p_staff_id, false);
  SELECT * INTO v_operator FROM office_staff WHERE auth_user_id = p_caller LIMIT 1;
  SELECT email INTO v_email FROM auth.users WHERE id = v_target.auth_user_id;

  INSERT INTO password_change_logs
    (auth_user_id, staff_id, staff_name, email, login_id, kind,
     operator_staff_id, operator_staff_name, user_agent, ip_address, forwarded_for)
  VALUES (
    v_target.auth_user_id, v_target.id, v_target.name, v_email, public.login_id_from_email(v_email), 'admin_reset',
    v_operator.id, v_operator.name, p_user_agent, p_ip_address, p_forwarded_for
  );

  PERFORM public.sync_password_fingerprint(v_target.auth_user_id);
END;
$$;

ALTER FUNCTION "public"."log_admin_password_reset"("p_caller" "uuid", "p_staff_id" bigint, "p_user_agent" "text", "p_ip_address" "text", "p_forwarded_for" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_admin_worker_password_reset"("p_caller" "uuid", "p_worker_id" bigint, "p_user_agent" "text" DEFAULT NULL::"text", "p_ip_address" "text" DEFAULT NULL::"text", "p_forwarded_for" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
  v_operator office_staff%ROWTYPE;
  v_staff_id bigint;
  v_email text;
BEGIN
  v_target := public.assert_can_manage_worker_login(p_caller, p_worker_id, false);
  SELECT * INTO v_operator FROM office_staff WHERE auth_user_id = p_caller LIMIT 1;
  SELECT email INTO v_email FROM auth.users WHERE id = v_target.auth_user_id;
  v_staff_id := public.staff_id_for_auth_user(v_target.auth_user_id);

  INSERT INTO password_change_logs
    (auth_user_id, staff_id, staff_name, worker_id, email, login_id, kind,
     operator_staff_id, operator_staff_name, user_agent, ip_address, forwarded_for)
  VALUES (
    v_target.auth_user_id, v_staff_id, v_target.name, v_target.id, v_email, public.login_id_from_email(v_email), 'admin_reset',
    v_operator.id, v_operator.name, p_user_agent, p_ip_address, p_forwarded_for
  );

  PERFORM public.sync_password_fingerprint(v_target.auth_user_id);
END;
$$;

ALTER FUNCTION "public"."log_admin_worker_password_reset"("p_caller" "uuid", "p_worker_id" bigint, "p_user_agent" "text", "p_ip_address" "text", "p_forwarded_for" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_department_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  INSERT INTO organization_change_logs (changed_by, target_type, target_id, action, before, after)
  VALUES (
    auth.uid(), 'department',
    CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END,
    lower(TG_OP),
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) - 'updated_at' END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) - 'updated_at' END
  );
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."log_department_change"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_password_change"("p_kind" "text" DEFAULT 'recovery'::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_kind text := COALESCE(NULLIF(p_kind, ''), 'recovery');
  v_headers json;
  v_staff office_staff%ROWTYPE;
  v_worker_id bigint;
  v_worker_name text;
  v_email text;
  v_user_updated_at timestamptz;
  v_fingerprint text;
  v_prev_fingerprint text;
  v_xff text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;

  IF v_kind NOT IN ('recovery', 'self') THEN
    RAISE EXCEPTION 'invalid password change kind: %', v_kind;
  END IF;

  SELECT email,
         updated_at,
         encode(sha256(convert_to(COALESCE(encrypted_password, ''), 'UTF8')), 'hex')
    INTO v_email, v_user_updated_at, v_fingerprint
  FROM auth.users WHERE id = v_uid;

  SELECT password_fingerprint INTO v_prev_fingerprint
  FROM password_change_log_state WHERE auth_user_id = v_uid;

  IF FOUND THEN
    -- パスワードが前回記録時から変わっていなければ記録しない
    IF v_prev_fingerprint = v_fingerprint THEN
      RETURN;
    END IF;
  ELSIF v_user_updated_at IS NULL OR v_user_updated_at < now() - interval '10 minutes' THEN
    RETURN;
  END IF;

  BEGIN
    v_headers := current_setting('request.headers', true)::json;
  EXCEPTION WHEN others THEN
    v_headers := NULL;
  END;

  v_xff := NULLIF(trim(COALESCE(v_headers ->> 'x-forwarded-for', '')), '');

  SELECT * INTO v_staff FROM office_staff WHERE auth_user_id = v_uid LIMIT 1;
  SELECT id, name INTO v_worker_id, v_worker_name FROM "Workers" WHERE auth_user_id = v_uid LIMIT 1;

  INSERT INTO password_change_logs
    (auth_user_id, staff_id, staff_name, worker_id, email, login_id, kind, user_agent, ip_address, forwarded_for)
  VALUES (
    v_uid,
    v_staff.id,
    COALESCE(v_staff.name, v_worker_name),
    v_worker_id,
    v_email,
    public.login_id_from_email(v_email),
    v_kind,
    v_headers ->> 'user-agent',
    COALESCE(
      NULLIF(trim(COALESCE(v_headers ->> 'cf-connecting-ip', '')), ''),
      NULLIF(trim(split_part(COALESCE(v_xff, ''), ',', 1)), '')
    ),
    v_xff
  );

  INSERT INTO password_change_log_state (auth_user_id, password_fingerprint, updated_at)
  VALUES (v_uid, v_fingerprint, now())
  ON CONFLICT (auth_user_id) DO UPDATE
    SET password_fingerprint = EXCLUDED.password_fingerprint,
        updated_at = EXCLUDED.updated_at;
END;
$$;

ALTER FUNCTION "public"."log_password_change"("p_kind" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_worker_department_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF NEW.department_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.department_id END) THEN
    INSERT INTO organization_change_logs (changed_by, target_type, target_id, action, before, after)
    VALUES (
      auth.uid(), 'worker', NEW.id, lower(TG_OP),
      CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('department_id', OLD.department_id) END,
      jsonb_build_object('department_id', NEW.department_id)
    );
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."log_worker_department_change"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."login_id_email_domain"() RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$ SELECT 'login.invalid'::text; $$;

ALTER FUNCTION "public"."login_id_email_domain"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."login_id_from_email"("p_email" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT CASE
    WHEN right(lower(p_email), length(public.login_id_email_domain()) + 1) = '@' || public.login_id_email_domain()
      THEN left(lower(p_email), length(p_email) - length(public.login_id_email_domain()) - 1)
    ELSE NULL
  END;
$$;

ALTER FUNCTION "public"."login_id_from_email"("p_email" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."mark_password_change_logs_read"("p_until" timestamp with time zone) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;
  IF p_until IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO password_change_log_reads (auth_user_id, last_read_at)
  VALUES (auth.uid(), p_until)
  ON CONFLICT (auth_user_id) DO UPDATE
    SET last_read_at = GREATEST(password_change_log_reads.last_read_at, EXCLUDED.last_read_at);
END;
$$;

ALTER FUNCTION "public"."mark_password_change_logs_read"("p_until" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."merge_worker_login_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_expected_auth_user_id" "uuid") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
  v_staff office_staff%ROWTYPE;
BEGIN
  v_target := public._assert_worker_mergeable(p_caller, p_worker_id, true);
  v_staff := public._assert_staff_linkable(p_caller, p_staff_id, true);
  IF v_target.auth_user_id IS DISTINCT FROM p_expected_auth_user_id THEN
    RAISE EXCEPTION '操作中にこの作業員のログインが変わりました。画面を開き直してください。' USING ERRCODE = '23505';
  END IF;

  PERFORM set_config('app.bypass_worker_protect_trigger', 'on', true);
  UPDATE "Workers" SET auth_user_id = v_staff.auth_user_id WHERE id = p_worker_id;
  PERFORM set_config('app.bypass_worker_protect_trigger', 'off', true);

  RETURN v_target.auth_user_id;
END;
$$;

ALTER FUNCTION "public"."merge_worker_login_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_expected_auth_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."my_foreman_project_ids"() RETURNS bigint[]
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(array_agg(p.id), '{}')
    FROM "Projects" p
   WHERE p.foreman_worker_id IS NOT NULL
     AND p.foreman_worker_id = public.current_worker_id();
$$;

ALTER FUNCTION "public"."my_foreman_project_ids"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."my_site_manager_approver_project_ids"() RETURNS bigint[]
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(array_agg(p.id), '{}')
    FROM public."Projects" p
   WHERE p.site_manager_1_worker_id IS NOT NULL
     AND p.site_manager_1_worker_id = public.current_worker_id();
$$;

ALTER FUNCTION "public"."my_site_manager_approver_project_ids"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."my_site_manager_member_keys"() RETURNS "text"[]
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT COALESCE(array_agg(p.id::text || ':' || btrim(w.name)), '{}')
    FROM public."Projects" p
    JOIN public."Workers" w
      ON w.id IN (p.site_manager_1_worker_id, p.site_manager_2_worker_id,
                  p.site_manager_3_worker_id, p.site_manager_4_worker_id)
   WHERE public.current_worker_id() IS NOT NULL
     AND public.current_worker_id() IN (p.foreman_worker_id, p.site_manager_1_worker_id)
     AND w.name IS NOT NULL;
$$;

ALTER FUNCTION "public"."my_site_manager_member_keys"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."normalize_company_name"("p_name" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT regexp_replace(
    normalize(COALESCE(p_name, ''), NFKC),
    '(\(有\)|\(株\)|有限会社|株式会社|\s)',
    '',
    'g'
  );
$$;

ALTER FUNCTION "public"."normalize_company_name"("p_name" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."overwrite_paste"("paste_data" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
declare
    paste_target jsonb;
    new_assignment jsonb;
    target_worker_id int;
    target_date date;
    assignments_to_add jsonb;
    order_index int;
begin
    for paste_target in select * from jsonb_array_elements(paste_data) loop
        target_worker_id := (paste_target->>'worker_id')::int;
        target_date      := (paste_target->>'target_date')::date;
        assignments_to_add := paste_target->'assignments_to_add';

        if jsonb_array_length(assignments_to_add) > 3 then
            raise exception 'Cannot add more than 3 assignments to a single day for worker_id % on %', target_worker_id, target_date;
        end if;

        delete from public."Assignments"
        where "workerId" = target_worker_id and "date" = target_date;

        order_index := 0;
        if jsonb_array_length(assignments_to_add) > 0 then
            for new_assignment in select * from jsonb_array_elements(assignments_to_add) loop
                insert into public."Assignments" ("workerId", "date", "projectId", "title", "assignment_order")
                values (
                    target_worker_id,
                    target_date,
                    (new_assignment->>'project_id')::int,
                    new_assignment->>'title',
                    order_index
                );
                order_index := order_index + 1;
            end loop;
        end if;
    end loop;
end;
$$;

ALTER FUNCTION "public"."overwrite_paste"("paste_data" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."protect_estimate_approval_columns"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_staff_id integer;
  v_rpc boolean := COALESCE(current_setting('app.estimates_status_rpc', true), '') = '1';
  v_revert boolean;
  v_ignored text[] := ARRAY['status','updated_at','deleted_at','approved_by','approved_at','returned_reason','lost_reason','project_id'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION '新規見積は下書きとして作成してください。';
    END IF;
    RETURN NEW;
  END IF;
  v_revert := NEW.status = 'draft' AND OLD.status <> 'draft';
  -- Approval RPC flags never bypass the content comparison.
  IF (OLD.status <> 'draft' OR OLD.deleted_at IS NOT NULL) AND
     (to_jsonb(NEW) - v_ignored) IS DISTINCT FROM (to_jsonb(OLD) - v_ignored) THEN
    RAISE EXCEPTION '下書き以外の見積内容・承認者は変更できません。';
  END IF;
  IF v_revert THEN
    SELECT id INTO v_staff_id FROM public.office_staff WHERE auth_user_id = auth.uid();
    IF NOT public.is_admin() AND OLD.staff_id IS NOT NULL AND OLD.staff_id IS DISTINCT FROM v_staff_id THEN
      RAISE EXCEPTION '下書きに戻す操作は作成者本人のみ実行できます。';
    END IF;
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.returned_reason := '';
    NEW.lost_reason := '';
  ELSE
    IF NOT v_rpc AND (
      (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approved','returned'))
      OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
      OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
      OR NEW.returned_reason IS DISTINCT FROM OLD.returned_reason
    ) THEN
      RAISE EXCEPTION '承認・差し戻しは承認RPC経由でのみ実行できます。';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT v_revert THEN
    IF NOT (
      (OLD.status = 'draft' AND NEW.status = 'pending'
       AND COALESCE(current_setting('app.estimates_save_rpc', true), '') = '1')
      OR (OLD.status = 'pending' AND NEW.status IN ('approved','returned') AND v_rpc)
      OR (OLD.status = 'approved' AND NEW.status = 'submitted')
      OR (OLD.status = 'submitted' AND NEW.status IN ('ordered','lost'))
    ) THEN RAISE EXCEPTION '許可されていない見積ステータス遷移です。'; END IF;
  END IF;
  IF NEW.status = 'pending' AND NOT EXISTS (
    SELECT 1 FROM public.office_staff WHERE id = NEW.approver_staff_id AND is_approver
  ) THEN RAISE EXCEPTION '有効な承認者を選択してください。'; END IF;
  IF NEW.lost_reason IS DISTINCT FROM OLD.lost_reason AND NOT v_revert
     AND NOT (OLD.status = 'submitted' AND (
       NEW.status = 'lost' OR (NEW.status = 'ordered' AND COALESCE(NEW.lost_reason,'')='')
     )) THEN
    RAISE EXCEPTION '失注理由は失注への遷移時のみ変更できます。';
  END IF;
  -- Project linkage is separate from estimate contents and required by the order flow.
  IF NEW.project_id IS DISTINCT FROM OLD.project_id AND OLD.status <> 'draft'
     AND NEW.status <> 'ordered' AND NEW.project_id IS NOT NULL THEN
    RAISE EXCEPTION '工事案件への連携は受注時のみ変更できます。';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."protect_estimate_approval_columns"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."protect_estimate_child_content"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_id bigint;
  v_parent public.estimates;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.estimate_id IS DISTINCT FROM OLD.estimate_id THEN
    RAISE EXCEPTION '明細・シートの所属見積は変更できません。';
  END IF;
  v_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.estimate_id ELSE NEW.estimate_id END;
  SELECT * INTO v_parent FROM public.estimates WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN
    -- Parent DELETE CASCADE: the parent has already been removed.
    IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    IF TG_TABLE_NAME = 'estimate_items' AND TG_OP = 'UPDATE' AND pg_trigger_depth() > 1
       AND (to_jsonb(NEW) - ARRAY['linked_sheet_id','linked_category_item_id','parent_id'])
         IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['linked_sheet_id','linked_category_item_id','parent_id'])
       AND ((to_jsonb(NEW)->>'linked_sheet_id') IS NULL OR (to_jsonb(NEW)->'linked_sheet_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->'linked_sheet_id'))
       AND ((to_jsonb(NEW)->>'linked_category_item_id') IS NULL OR (to_jsonb(NEW)->'linked_category_item_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->'linked_category_item_id'))
       AND ((to_jsonb(NEW)->>'parent_id') IS NULL OR (to_jsonb(NEW)->'parent_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->'parent_id')) THEN RETURN NEW; END IF;
    RAISE EXCEPTION '所属見積が見つかりません。';
  END IF;
  -- Preserve purge_expired_estimates, which explicitly deletes children first.
  IF TG_OP = 'DELETE' AND v_parent.deleted_at < now() - interval '30 days'
     AND (public.is_admin() OR public.current_staff_role() = 'office') THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME = 'estimate_items' AND TG_OP = 'UPDATE' AND pg_trigger_depth() > 1
     AND v_parent.deleted_at < now() - interval '30 days'
     AND (public.is_admin() OR public.current_staff_role() = 'office')
     AND (to_jsonb(NEW) - ARRAY['linked_sheet_id','linked_category_item_id','parent_id'])
       IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['linked_sheet_id','linked_category_item_id','parent_id'])
     AND ((to_jsonb(NEW)->>'linked_sheet_id') IS NULL OR (to_jsonb(NEW)->'linked_sheet_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->'linked_sheet_id'))
     AND ((to_jsonb(NEW)->>'linked_category_item_id') IS NULL OR (to_jsonb(NEW)->'linked_category_item_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->'linked_category_item_id'))
     AND ((to_jsonb(NEW)->>'parent_id') IS NULL OR (to_jsonb(NEW)->'parent_id') IS NOT DISTINCT FROM (to_jsonb(OLD)->'parent_id')) THEN RETURN NEW; END IF;
  IF v_parent.status <> 'draft' OR v_parent.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION '下書き以外の見積明細・シートは変更できません。';
  END IF;
  IF TG_TABLE_NAME = 'estimate_items' AND TG_OP <> 'DELETE' THEN
    IF (NEW.sheet_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.estimate_sheets WHERE id=NEW.sheet_id AND estimate_id=v_id))
       OR (NEW.linked_sheet_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.estimate_sheets WHERE id=NEW.linked_sheet_id AND estimate_id=v_id))
       OR (NEW.linked_category_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.estimate_items WHERE id=NEW.linked_category_item_id AND estimate_id=v_id AND item_type='category')) THEN
      RAISE EXCEPTION 'リンク先・所属シートが同じ見積に属していません。';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;

ALTER FUNCTION "public"."protect_estimate_child_content"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."protect_office_staff_privileged_columns"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF coalesce(current_setting('app.bypass_staff_protect_trigger', true), 'off') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.role = 'system_admin' AND NOT is_system_admin() THEN
      RAISE EXCEPTION 'システム管理者はシステム管理者だけが追加できます。';
    END IF;
    IF NEW.role = 'admin' AND NOT is_system_admin() THEN
      RAISE EXCEPTION '管理者はシステム管理者だけが追加できます。';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'system_admin' AND NOT is_system_admin() THEN
      RAISE EXCEPTION 'システム管理者はシステム管理者だけが削除できます。';
    END IF;
    IF OLD.role = 'admin' AND NOT is_system_admin() THEN
      RAISE EXCEPTION '管理者はシステム管理者だけが削除できます。';
    END IF;
    -- ログインのある担当者は Edge Function（Auth ユーザーも一緒に消す）からだけ削除できる
    IF OLD.auth_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'ログインIDのある担当者は、担当者設定の削除ボタンから削除してください。';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE
  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
     OR NEW.is_approver IS DISTINCT FROM OLD.is_approver THEN
    IF NOT is_admin() THEN
      RAISE EXCEPTION 'role, auth_user_id, is_approver は管理者のみ変更できます。';
    END IF;
    -- システム管理者への昇格・システム管理者からの降格・システム管理者の行の付け替えは、システム管理者だけ
    IF (OLD.role = 'system_admin' OR NEW.role = 'system_admin') AND NOT is_system_admin() THEN
      RAISE EXCEPTION 'システム管理者の権限・紐付けはシステム管理者だけが変更できます。';
    END IF;
  END IF;
  -- 管理者への昇格・管理者からの降格・管理者の行の付け替えも、システム管理者だけ（決定 #11）。
  -- admin どうしで降格→パスワードリセット→成り代わり、ができないようにする。
  IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id)
     AND (OLD.role = 'admin' OR NEW.role = 'admin')
     AND NOT is_system_admin() THEN
    RAISE EXCEPTION '管理者の任命・解任と紐付けの変更は、システム管理者だけができます。';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."protect_office_staff_privileged_columns"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."protect_office_staff_worker_id"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_login_worker_id bigint;
BEGIN
  -- 社員の削除に伴う外部キーの ON DELETE SET NULL は通す（事務も社員を削除できるため）
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND NEW.worker_id IS NULL THEN
    RETURN NEW;
  END IF;
  -- 担当者のログインを別のログインに付け替えたら、つないだ社員を外す（行を別の人に使い回したときに前の社員として判定させない）。
  -- ログインのなかった担当者に初めてログインを発行したとき（OLD が NULL）は、同じ人なので外さない。
  IF TG_OP = 'UPDATE'
     AND NEW.worker_id IS NOT DISTINCT FROM OLD.worker_id
     AND OLD.auth_user_id IS NOT NULL
     AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    NEW.worker_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.worker_id IS NOT DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.worker_id END) THEN
    RETURN NEW;
  END IF;
  -- ログインしていない接続（DB を直接操作する管理作業・service_role）は通す。anon は RLS で office_staff を書けない
  IF coalesce(current_setting('app.bypass_staff_protect_trigger', true), 'off') <> 'on'
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin() THEN
    RAISE EXCEPTION '担当者と社員のつなぎ替えは管理者だけができます。';
  END IF;
  IF NEW.worker_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM "Workers" w WHERE w.id = NEW.worker_id AND w.subcontractor_id IS NOT NULL) THEN
    RAISE EXCEPTION '下請けの作業員は担当者につなげません。';
  END IF;
  -- 作業員画面のログインがある社員は、同じログインの担当者にしかつなげない（別人のなりすましを防ぐ）
  IF NEW.worker_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM "Workers" w
        WHERE w.id = NEW.worker_id
          AND w.auth_user_id IS NOT NULL
          AND w.auth_user_id IS DISTINCT FROM NEW.auth_user_id) THEN
    RAISE EXCEPTION 'この社員は別のログインに結びついているため、この担当者にはつなげません。';
  END IF;
  -- 担当者兼作業員（同じログインの作業員がいる担当者）は、その作業員にしかつなげない
  -- （current_employee_id() と current_worker_id() が別の社員を指さないようにする）
  IF NEW.worker_id IS NOT NULL AND NEW.auth_user_id IS NOT NULL THEN
    SELECT w.id INTO v_login_worker_id
      FROM "Workers" w
     WHERE w.auth_user_id = NEW.auth_user_id
     LIMIT 1;
    IF v_login_worker_id IS NOT NULL AND v_login_worker_id <> NEW.worker_id THEN
      RAISE EXCEPTION 'この担当者は作業員画面のログインが別の社員と同じため、その社員にしかつなげません。';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."protect_office_staff_worker_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."protect_workers_auth_user_id"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF coalesce(current_setting('app.bypass_worker_protect_trigger', true), 'off') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.auth_user_id IS NOT NULL THEN
      RAISE EXCEPTION '作業員のログインは作業員マスタの「ID発行」から設定してください。';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.auth_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'ログインIDのある作業員は、作業員マスタの削除ボタンから削除してください。';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION '作業員のログインの紐付けは、作業員マスタのログイン操作からだけ変更できます。';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."protect_workers_auth_user_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."protect_workers_subcontractor_row"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF coalesce(current_setting('app.bypass_subcontractor_sync', true), 'off') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.subcontractor_id IS NOT NULL THEN
      RAISE EXCEPTION '下請け会社の配置行は、下請け会社マスタから登録してください。';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.subcontractor_id IS NOT NULL THEN
      RAISE EXCEPTION '下請け会社の配置行は削除できません。下請け会社マスタで無効にしてください。';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.subcontractor_id IS DISTINCT FROM OLD.subcontractor_id THEN
    RAISE EXCEPTION '下請け会社との紐づけは変更できません。';
  END IF;
  IF OLD.subcontractor_id IS NOT NULL
     AND (NEW.name IS DISTINCT FROM OLD.name
          OR NEW.show_in_assignment IS DISTINCT FROM OLD.show_in_assignment
          OR NEW.resignation_date IS DISTINCT FROM OLD.resignation_date) THEN
    RAISE EXCEPTION '下請け会社の配置行の名前・表示は、下請け会社マスタから変更してください。';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."protect_workers_subcontractor_row"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."purge_expired_estimates"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_count integer;
BEGIN
  -- coalesce で NULL を false に落としてから NOT を取る（未認証を確実に弾く）
  IF NOT coalesce(is_admin() OR current_staff_role() = 'office', false) THEN
    RAISE EXCEPTION '権限がありません';
  END IF;

  DELETE FROM estimate_items
  WHERE estimate_id IN (
    SELECT id FROM estimates
    WHERE deleted_at IS NOT NULL
      AND deleted_at < now() - interval '30 days'
  );

  DELETE FROM estimates
  WHERE deleted_at IS NOT NULL
    AND deleted_at < now() - interval '30 days';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION "public"."purge_expired_estimates"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."recalc_project_early_overtime"("p_project_id" bigint, "p_from_date" "date", "p_dry_run" boolean DEFAULT true) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_rule_start date := public._early_rule_start_date();
  v_from date;
  v_records integer := 0;
  v_departures integer := 0;
  v_changed integer := 0;
  v_kept integer := 0;
  v_key record;
  v_status text;
  v_before numeric;
  v_after numeric;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '計算し直す権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION '現場が指定されていません。' USING ERRCODE = '22023';
  END IF;
  IF v_rule_start IS NULL THEN
    RETURN jsonb_build_object('from', NULL, 'records', 0, 'departures', 0, 'approvals_changed', 0, 'approvals_kept', 0);
  END IF;
  v_from := GREATEST(COALESCE(p_from_date, v_rule_start), v_rule_start);

  BEGIN
    -- 早出の列を書き換える UPDATE でトリガーを動かし、現場の今の条件で求め直す。
    -- 値が変わる行だけにする（版 updated_at を進めると、その日報を開いている作業員の送信が競合で止まるため）
    UPDATE public."TaskRecords" t SET early_overtime_hours = t.early_overtime_hours
     WHERE t.project_id = p_project_id AND t.date >= v_from
       AND NOT EXISTS (
         SELECT 1
           FROM public._calc_early_split(t.start_time, t.end_time, t.overtime_hours, t.date, t.project_id) s
          WHERE s.early_ok IS NOT DISTINCT FROM t.early_overtime_hours
            AND s.early_unapproved IS NOT DISTINCT FROM t.early_unapproved_hours
       );
    GET DIAGNOSTICS v_records = ROW_COUNT;

    FOR v_key IN SELECT worker_name, date FROM public."WorkerDailyDepartures"
                  WHERE project_id = p_project_id AND date >= v_from LOOP
      PERFORM public._refresh_worker_departure(v_key.worker_name, v_key.date);
      v_departures := v_departures + 1;
    END LOOP;

    FOR v_key IN
      SELECT worker_name, date FROM public."TaskRecords" WHERE project_id = p_project_id AND date >= v_from
      UNION
      SELECT worker_name, date FROM public."WorkerDailyDepartures" WHERE project_id = p_project_id AND date >= v_from
    LOOP
      v_status := NULL;
      v_before := NULL;
      SELECT status, requested_hours INTO v_status, v_before FROM public."OvertimeApprovals"
       WHERE project_id = p_project_id AND worker_name = v_key.worker_name AND date = v_key.date;
      IF v_status = 'approved' THEN
        v_kept := v_kept + 1;  -- 職長がサインした事実を残す
        CONTINUE;
      END IF;
      v_after := public._late_overtime_total(p_project_id, v_key.worker_name, v_key.date);
      IF COALESCE(v_before, 0) IS DISTINCT FROM v_after THEN
        v_changed := v_changed + 1;
      END IF;
      PERFORM public._sync_overtime_approval_from_records(p_project_id, v_key.worker_name, v_key.date, NULL);
    END LOOP;

    IF p_dry_run THEN
      RAISE EXCEPTION '__early_recalc_dry_run__';  -- 件数だけ残して取り消す
    END IF;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> '__early_recalc_dry_run__' THEN
      RAISE;
    END IF;
  END;

  RETURN jsonb_build_object(
    'from', v_from,
    'records', v_records,
    'departures', v_departures,
    'approvals_changed', v_changed,
    'approvals_kept', v_kept
  );
END;
$$;

ALTER FUNCTION "public"."recalc_project_early_overtime"("p_project_id" bigint, "p_from_date" "date", "p_dry_run" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."regenerate_schedule_share_token"() RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
    v_token text;
BEGIN
    IF NOT coalesce(public.is_admin(), false) THEN
        RAISE EXCEPTION 'permission denied';
    END IF;
    v_token := encode(extensions.gen_random_bytes(24), 'hex');
    UPDATE public.schedule_share SET token = v_token, updated_at = now() WHERE id = 1;
    RETURN v_token;
END;
$$;

ALTER FUNCTION "public"."regenerate_schedule_share_token"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reorder_projects"("p_ordered_ids" bigint[], "p_moved_id" bigint, "p_status" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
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
$$;

ALTER FUNCTION "public"."reorder_projects"("p_ordered_ids" bigint[], "p_moved_id" bigint, "p_status" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reprice_records_after_ukeoi_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF OLD.type = '請負' AND EXISTS (SELECT 1 FROM public."Projects" p WHERE p.id = OLD.project_id) THEN
    UPDATE public."SubcontractorRecords"
       SET unit_price = unit_price
     WHERE project_id = OLD.project_id
       AND subcontractor_id = OLD.subcontractor_id
       AND COALESCE(unit_price, 0) = 0;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."reprice_records_after_ukeoi_change"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."request_paid_leave"("p_date" "date", "p_part" "text", "p_reason" "text" DEFAULT NULL::"text") RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."request_paid_leave"("p_date" "date", "p_part" "text", "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."resolve_approval_chain"("p_worker_id" bigint) RETURNS TABLE("step" integer, "department_id" bigint, "approver_worker_id" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."resolve_approval_chain"("p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."restore_estimate"("p_estimate_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_deleted_at timestamptz;
BEGIN
  -- coalesce で NULL を false に落としてから NOT を取る（未認証を確実に弾く）
  IF NOT coalesce(is_admin() OR current_staff_role() = 'office', false) THEN
    RAISE EXCEPTION '権限がありません';
  END IF;

  SELECT deleted_at INTO v_deleted_at
  FROM estimates
  WHERE id = p_estimate_id
  FOR UPDATE;

  IF v_deleted_at IS NULL THEN
    RAISE EXCEPTION '削除されていない見積書です';
  END IF;

  IF v_deleted_at < now() - interval '30 days' THEN
    RAISE EXCEPTION '削除から30日を過ぎているため復元できません';
  END IF;

  UPDATE estimates SET deleted_at = NULL WHERE id = p_estimate_id;
END;
$$;

ALTER FUNCTION "public"."restore_estimate"("p_estimate_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."return_estimate"("p_estimate_id" bigint, "p_reason" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_staff_id integer;
  v_status text;
  v_approver_staff_id integer;
BEGIN
  SELECT id INTO v_staff_id
    FROM office_staff WHERE auth_user_id = auth.uid();
  IF v_staff_id IS NULL THEN
    RAISE EXCEPTION '担当者情報が見つかりません。';
  END IF;

  SELECT status, approver_staff_id INTO v_status, v_approver_staff_id
    FROM estimates WHERE id = p_estimate_id AND deleted_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の見積が見つかりません。';
  END IF;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'この見積は承認依頼中ではないため差し戻しできません。';
  END IF;
  IF v_approver_staff_id IS DISTINCT FROM v_staff_id THEN
    RAISE EXCEPTION '指名された承認者のみが差し戻しできます。';
  END IF;

  PERFORM set_config('app.estimates_status_rpc', '1', true);
  UPDATE estimates
     SET status = 'returned',
         returned_reason = COALESCE(p_reason, ''),
         updated_at = now()
   WHERE id = p_estimate_id;
  PERFORM set_config('app.estimates_status_rpc', '0', true);
END;
$$;

ALTER FUNCTION "public"."return_estimate"("p_estimate_id" bigint, "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_daily_report"("p_payload" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  v_worker text;
  v_worker_id bigint;
  v_project bigint := NULLIF(p_payload->>'project_id', '')::bigint;
  v_date date := NULLIF(p_payload->>'date', '')::date;
  v_privileged boolean := public.is_office_or_admin();
  v_foreman boolean;
  v_inserted jsonb := '[]'::jsonb;
  v_remapped jsonb := '[]'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_row jsonb;
  v_data jsonb;
  v_count integer;
  v_new_id bigint;
  v_ot_project bigint;
  v_approval_failed boolean := false;
  v_recalc_only boolean;
  v_breaks jsonb;
  v_break_saved boolean := false;
  v_dep jsonb;
  v_dep_time time;
  v_dep_current public."WorkerDailyDepartures";
  v_dep_projects bigint[] := '{}';
  v_old_dep_project bigint;
BEGIN
  IF NOT (v_privileged OR COALESCE(public.current_staff_role() = 'worker', false)) THEN
    RAISE EXCEPTION '日報を保存する権限がありません。' USING ERRCODE = '42501';
  END IF;
  -- 作業員アカウントは送られた作業員名・ID を使わず本人にする（担当者は代理入力として申告どおり）
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(NULLIF(p_payload->>'worker_id', '')::bigint, p_payload->>'worker_name') e;
  IF v_worker IS NULL THEN
    IF v_privileged THEN
      RAISE EXCEPTION '日報の保存内容が不正です。' USING ERRCODE = '22023';
    END IF;
    RAISE EXCEPTION '日報を保存する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF v_project IS NULL OR v_date IS NULL THEN
    RAISE EXCEPTION '日報の保存内容が不正です。' USING ERRCODE = '22023';
  END IF;
  -- 作業員の画面は、読み込んだときの版と休憩設定を必ず送る（20261120010000 以降の画面）。
  IF NOT v_privileged
     AND (jsonb_typeof(p_payload->'expected_versions') IS DISTINCT FROM 'object'
          OR NOT (p_payload ? 'break_durations')) THEN
    RAISE EXCEPTION '画面が古いため送信できません。作業日報の画面を開き直して（再読み込みして）から、もう一度送信してください。'
      USING ERRCODE = '22023';
  END IF;
  -- 職長判定: 作業員名と worker_id が同じ人で、その人がこの現場の職長であること
  v_foreman := v_privileged OR public.is_declared_foreman(v_project, v_worker_id, v_worker);

  -- ---------- 楽観ロック（書き込みより前に 1 回だけ確かめる） ----------
  PERFORM 1 FROM public."TaskRecords" t
   WHERE t.worker_name = v_worker
     AND t.id IN (
       SELECT x::bigint FROM jsonb_array_elements_text(COALESCE(p_payload->'delete_ids', '[]'::jsonb)) x
       UNION
       SELECT (u->>'id')::bigint FROM jsonb_array_elements(COALESCE(p_payload->'updates', '[]'::jsonb)) u
     )
   FOR UPDATE;

  IF jsonb_typeof(p_payload->'expected_versions') = 'object' THEN
    WITH touched AS (
      SELECT x::bigint AS id, false AS is_update
        FROM jsonb_array_elements_text(COALESCE(p_payload->'delete_ids', '[]'::jsonb)) x
      UNION ALL
      SELECT (u->>'id')::bigint, true
        FROM jsonb_array_elements(COALESCE(p_payload->'updates', '[]'::jsonb)) u
    ), expected AS (
      SELECT t.id, bool_or(t.is_update) AS is_update,
             (p_payload->'expected_versions'->>t.id::text)::timestamptz AS v
        FROM touched t
       WHERE p_payload->'expected_versions' ? t.id::text
       GROUP BY t.id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind', 'task_record',
             'id', e.id,
             'reason', CASE WHEN r.id IS NULL THEN 'deleted' ELSE 'updated' END,
             'current_updated_at', r.updated_at) ORDER BY e.id), '[]'::jsonb)
      INTO v_conflicts
      FROM expected e
      LEFT JOIN public."TaskRecords" r ON r.id = e.id AND r.worker_name = v_worker
     WHERE (r.id IS NULL AND e.is_update)
        OR (r.id IS NOT NULL AND r.updated_at IS DISTINCT FROM e.v);
  END IF;

  -- 出発時間: 読んだときの版が送られていれば比べる（事務が管理画面で直していたら競合）
  v_dep := p_payload->'departure';
  IF jsonb_typeof(v_dep) = 'object' AND v_dep ? 'expected_updated_at' THEN
    SELECT * INTO v_dep_current FROM public."WorkerDailyDepartures"
     WHERE worker_name = v_worker AND date = v_date FOR UPDATE;
    IF v_dep_current.updated_at IS DISTINCT FROM NULLIF(v_dep->>'expected_updated_at', '')::timestamptz THEN
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
        'kind', 'departure', 'reason', 'updated', 'current_updated_at', v_dep_current.updated_at));
    END IF;
  END IF;

  -- 進捗（職長のみ）: 読んだときの値が送られていれば比べる
  IF v_foreman THEN
    SELECT v_conflicts || COALESCE(jsonb_agg(jsonb_build_object(
             'kind', 'progress', 'id', pt.id,
             'reason', 'updated', 'current', pt.progress_percentage) ORDER BY pt.id), '[]'::jsonb)
      INTO v_conflicts
      FROM jsonb_array_elements(COALESCE(p_payload->'progress', '[]'::jsonb)) x
      JOIN public."ProjectTasks" pt ON pt.id = (x->>'id')::bigint AND pt."projectId" = v_project
     WHERE x ? 'expected_progress'
       AND pt.progress_percentage IS DISTINCT FROM NULLIF(x->>'expected_progress', '')::bigint;
  END IF;

  IF jsonb_array_length(v_conflicts) > 0 THEN
    RAISE EXCEPTION '他の人が先にこの日報か進捗を直しました。読み込み直してから、もう一度入力してください。'
      USING ERRCODE = 'PT409', DETAIL = v_conflicts::text;
  END IF;

  -- ---------- 削除（この作業員・この現場・この日の日報に限る） ----------
  DELETE FROM public."TaskRecords"
   WHERE worker_name = v_worker
     AND project_id = v_project
     AND date = v_date
     AND id IN (SELECT x::bigint FROM jsonb_array_elements_text(COALESCE(p_payload->'delete_ids', '[]'::jsonb)) x);

  -- 開始時刻を書き換える行は、先に開始時刻を外しておく（一意索引 task_records_worker_slot_key 対策）
  UPDATE public."TaskRecords" t
     SET start_time = NULL
   WHERE t.worker_name = v_worker
     AND t.project_id = v_project
     AND t.date = v_date
     AND t.id IN (
       SELECT (u->>'id')::bigint
         FROM jsonb_array_elements(COALESCE(p_payload->'updates', '[]'::jsonb)) u
        WHERE COALESCE(u->'data', '{}'::jsonb) ? 'start_time'
     );

  -- ---------- 更新（指定されたキーだけ書き換える） ----------
  FOR v_row IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'updates', '[]'::jsonb)) LOOP
    v_data := COALESCE(v_row->'data', '{}'::jsonb);
    v_recalc_only := NOT (v_row ? 'fallback_insert')
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_object_keys(v_data) k
         WHERE k NOT IN ('hours', 'overtime_hours', 'early_overtime_hours')
      );

    UPDATE public."TaskRecords" t SET
      hours          = CASE WHEN v_data ? 'hours' THEN COALESCE((v_data->>'hours')::float8, 0) ELSE t.hours END,
      overtime_hours = CASE WHEN v_data ? 'overtime_hours' THEN COALESCE((v_data->>'overtime_hours')::numeric, 0) ELSE t.overtime_hours END,
      early_overtime_hours = CASE WHEN v_data ? 'early_overtime_hours' THEN COALESCE((v_data->>'early_overtime_hours')::numeric, 0) ELSE t.early_overtime_hours END,
      start_time     = CASE WHEN v_data ? 'start_time' THEN NULLIF(v_data->>'start_time', '')::time ELSE t.start_time END,
      end_time       = CASE WHEN v_data ? 'end_time' THEN NULLIF(v_data->>'end_time', '')::time ELSE t.end_time END,
      note           = CASE WHEN v_data ? 'note' THEN COALESCE(v_data->>'note', '') ELSE t.note END,
      work_allowance = CASE WHEN v_data ? 'work_allowance' THEN COALESCE((v_data->>'work_allowance')::boolean, false) ELSE t.work_allowance END
    WHERE t.id = (v_row->>'id')::bigint
      AND t.worker_name = v_worker
      AND t.date = v_date
      AND (t.project_id = v_project OR v_recalc_only);
    GET DIAGNOSTICS v_count = ROW_COUNT;

    IF v_count = 0 THEN
      IF EXISTS (SELECT 1 FROM public."TaskRecords" t
                  WHERE t.id = (v_row->>'id')::bigint AND t.worker_name = v_worker) THEN
        RAISE EXCEPTION '別の日か別の現場の日報を書き換えようとしました。画面を読み込み直してから送信してください。'
          USING ERRCODE = '22023', DETAIL = format('record_id=%s', v_row->>'id');
      ELSIF v_row ? 'fallback_insert' THEN
        v_new_id := public._upsert_task_record(v_row->'fallback_insert', v_project, v_date, v_worker);
        v_remapped := v_remapped || jsonb_build_object('old_id', (v_row->>'id')::bigint, 'new_id', v_new_id);
      END IF;
    END IF;
  END LOOP;

  -- ---------- 追加（再送時は同じ時間枠の行を更新） ----------
  FOR v_row IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'inserts', '[]'::jsonb)) LOOP
    v_new_id := public._upsert_task_record(v_row, v_project, v_date, v_worker);
    v_inserted := v_inserted || to_jsonb(v_new_id);
  END LOOP;

  -- ---------- 休憩設定（作業員・日付単位）。キーがあるときだけ保存する ----------
  IF p_payload ? 'break_durations' THEN
    v_breaks := p_payload->'break_durations';
    IF jsonb_typeof(v_breaks) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION '休憩設定の内容が不正です。' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(v_breaks) > 3
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_breaks) b
          WHERE CASE WHEN jsonb_typeof(b) = 'number'
                     THEN (b #>> '{}')::numeric NOT BETWEEN 0 AND 180
                     ELSE true END
       ) THEN
      RAISE EXCEPTION '休憩設定の内容が不正です。' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public."WorkerDailyBreakSettings" (worker_name, date, break_durations, updated_at)
    VALUES (v_worker, v_date, v_breaks, now())
    ON CONFLICT (worker_name, date) DO UPDATE SET
      break_durations = EXCLUDED.break_durations,
      updated_at = now();
    v_break_saved := true;
  END IF;

  -- ---------- 出発時間（作業員・日付単位）。キーがあるときだけ保存する ----------
  IF p_payload ? 'departure' AND public._early_rule_active(v_date) THEN
    v_dep_time := CASE WHEN jsonb_typeof(v_dep) = 'object' THEN NULLIF(v_dep->>'departure_time', '')::time END;
    IF v_dep_time IS NOT NULL THEN
      IF NULLIF(v_dep->>'project_id', '')::bigint IS DISTINCT FROM v_project THEN
        RAISE EXCEPTION '出発時間は、保存している現場（現場①）に対して入れてください。' USING ERRCODE = '22023';
      END IF;
      v_old_dep_project := public._put_worker_departure(v_worker, v_date, v_project, v_dep_time);
    ELSIF EXISTS (SELECT 1 FROM public."WorkerDailyDepartures"
                   WHERE worker_name = v_worker AND date = v_date AND project_id = v_project) THEN
      -- 空なら、この現場への出発時間だけを消す（別の現場を現場①にした出発時間は残す）
      v_old_dep_project := public._put_worker_departure(v_worker, v_date, v_project, NULL);
    END IF;
  END IF;
  -- 作業の開始時刻が変わると移動時間も変わるので、毎回求め直す
  PERFORM public._refresh_worker_departure(v_worker, v_date);
  SELECT ARRAY_REMOVE(ARRAY[v_old_dep_project, (SELECT project_id FROM public."WorkerDailyDepartures"
                                                  WHERE worker_name = v_worker AND date = v_date)], NULL)
    INTO v_dep_projects;

  -- ---------- 職長のみ: 進捗・協力業者（20261107020000 と同じ） ----------
  IF jsonb_array_length(COALESCE(p_payload->'progress', '[]'::jsonb)) > 0
     OR jsonb_array_length(COALESCE(p_payload->'deleted_subcontractor_ids', '[]'::jsonb)) > 0
     OR jsonb_array_length(COALESCE(p_payload->'subcontractor_updates', '[]'::jsonb)) > 0
     OR jsonb_array_length(COALESCE(p_payload->'subcontractor_inserts', '[]'::jsonb)) > 0 THEN
    IF NOT v_foreman THEN
      RAISE EXCEPTION '進捗と協力業者はこの現場の職長のみ登録できます。' USING ERRCODE = '42501';
    END IF;

    UPDATE public."ProjectTasks" pt
       SET progress_percentage = round((x->>'progress_percentage')::numeric)::bigint
      FROM jsonb_array_elements(COALESCE(p_payload->'progress', '[]'::jsonb)) x
     WHERE pt.id = (x->>'id')::bigint AND pt."projectId" = v_project;

    DELETE FROM public."SubcontractorRecords"
     WHERE project_id = v_project
       AND id::text IN (SELECT jsonb_array_elements_text(COALESCE(p_payload->'deleted_subcontractor_ids', '[]'::jsonb)));

    UPDATE public."SubcontractorRecords" s
       SET company_name = x->>'company_name',
           worker_count = (x->>'worker_count')::numeric
      FROM jsonb_array_elements(COALESCE(p_payload->'subcontractor_updates', '[]'::jsonb)) x
     WHERE s.id::text = x->>'id' AND s.project_id = v_project;

    INSERT INTO public."SubcontractorRecords" AS s (id, project_id, date, company_name, worker_count, unit_price, worker_name)
    SELECT CASE WHEN x->>'client_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (x->>'client_id')::uuid ELSE gen_random_uuid() END,
           v_project, v_date, x->>'company_name', (x->>'worker_count')::numeric, 0, v_worker
      FROM jsonb_array_elements(COALESCE(p_payload->'subcontractor_inserts', '[]'::jsonb)) x
    ON CONFLICT (id) DO UPDATE SET
      company_name = EXCLUDED.company_name,
      worker_count = EXCLUDED.worker_count
    WHERE s.project_id = v_project AND s.date = v_date;
  END IF;

  -- ---------- 承認申請の同期。失敗しても日報の保存は取り消さない ----------
  BEGIN
    FOR v_row IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'overtime', '[]'::jsonb)) LOOP
      v_ot_project := (v_row->>'project_id')::bigint;
      CONTINUE WHEN v_ot_project IS DISTINCT FROM v_project AND NOT EXISTS (
        SELECT 1 FROM public."TaskRecords"
         WHERE project_id = v_ot_project AND worker_name = v_worker AND date = v_date
      );
      -- 承認が要る時間は送信値を使わず、保存済みの日報と出発時間から求める
      PERFORM public._sync_overtime_approval_from_records(v_ot_project, v_worker, v_date, v_row->>'reason');
    END LOOP;

    -- 出発時間の現場（新旧）は、送信に含まれていなくても同期する（理由は今のまま）
    FOREACH v_ot_project IN ARRAY v_dep_projects LOOP
      PERFORM public._sync_overtime_approval_from_records(v_ot_project, v_worker, v_date, NULL);
    END LOOP;

    IF p_payload ? 'allowance_task_names' THEN
      PERFORM public._sync_work_allowance_approval(
        v_project, v_worker, v_date,
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_payload->'allowance_task_names', '[]'::jsonb)))
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'save_daily_report: 承認申請の同期に失敗しました (%: %)', SQLSTATE, SQLERRM;
    v_approval_failed := true;
  END;

  RETURN jsonb_build_object(
    'inserted_ids', v_inserted,
    'remapped', v_remapped,
    'approval_sync_failed', v_approval_failed,
    'break_saved', v_break_saved,
    'versions', (SELECT COALESCE(jsonb_object_agg(t.id, t.updated_at), '{}'::jsonb)
                   FROM public."TaskRecords" t
                  WHERE t.worker_name = v_worker AND t.date = v_date),
    'departure', (SELECT to_jsonb(d) FROM public."WorkerDailyDepartures" d
                   WHERE d.worker_name = v_worker AND d.date = v_date)
  );
END;
$_$;

ALTER FUNCTION "public"."save_daily_report"("p_payload" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_estimate_items_v2"("p_estimate_id" bigint, "p_sheets" "jsonb", "p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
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

  RETURN jsonb_build_object('sheet_ids', to_jsonb(v_sheet_ids));
END;
$$;

ALTER FUNCTION "public"."save_estimate_items_v2"("p_estimate_id" bigint, "p_sheets" "jsonb", "p_items" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_estimate_v3"("p_estimate_id" bigint, "p_header" "jsonb", "p_sheets" "jsonb", "p_items" "jsonb", "p_submit" boolean DEFAULT false, "p_approver_staff_id" integer DEFAULT NULL::integer, "p_expected_updated_at" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  v_header public.estimates;
  v_id bigint;
  v_result jsonb;
  v_sum numeric;
  v_total numeric;
  v_current_updated_at timestamptz;
  v_updated_at timestamptz;
  v_has_config boolean := p_header ? 'fixed_fee_config';
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_admin() OR public.current_staff_role()='office', false) THEN
    RAISE EXCEPTION '権限がありません';
  END IF;
  IF jsonb_typeof(p_header) IS DISTINCT FROM 'object' OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_header) k WHERE k NOT IN ('estimate_number', 'customer_id', 'customer_honorific', 'title', 'site_location', 'work_period', 'issue_date', 'valid_until', 'payment_terms', 'notes', 'tax_rate', 'show_net', 'show_subtotals', 'stamp_header', 'show_approver', 'show_reform_logo', 'staff_id', 'net_calc_type', 'net_perc', 'net_amount', 'total_with_tax', 'project_id', 'show_fixed_fees', 'fixed_fee_config')
  ) THEN RAISE EXCEPTION '保存対象外の表紙フィールドが含まれています。'; END IF;
  IF v_has_config AND jsonb_typeof(p_header->'fixed_fee_config') NOT IN ('object', 'null') THEN
    RAISE EXCEPTION '法定福利費・安全費の設定の形が正しくありません。';
  END IF;
  v_header := jsonb_populate_record(NULL::public.estimates, p_header);
  IF v_header.estimate_number !~ '^\d{6}-\d{4}-\d{3}$'
     OR v_header.estimate_number IS NULL OR v_header.customer_id IS NULL
     OR COALESCE(btrim(v_header.title),'')='' OR v_header.issue_date IS NULL
     OR v_header.payment_terms IS NULL OR v_header.tax_rate IS NULL OR v_header.tax_rate < 0 THEN
    RAISE EXCEPTION '顧客・工事名・見積番号・日付・支払条件・税率を確認してください。';
  END IF;
  IF p_submit AND NOT EXISTS (SELECT 1 FROM public.office_staff WHERE id=p_approver_staff_id AND is_approver) THEN
    RAISE EXCEPTION '有効な承認者を選択してください。';
  END IF;
  IF p_estimate_id IS NULL THEN
    INSERT INTO public.estimates (estimate_number, customer_id, customer_honorific, title, site_location, work_period, issue_date, valid_until, payment_terms, notes, tax_rate, show_net, show_subtotals, stamp_header, show_approver, show_reform_logo, staff_id, net_calc_type, net_perc, net_amount, total_with_tax, project_id, show_fixed_fees, fixed_fee_config) VALUES (v_header.estimate_number, v_header.customer_id, v_header.customer_honorific, v_header.title, v_header.site_location, v_header.work_period, v_header.issue_date, v_header.valid_until, v_header.payment_terms, v_header.notes, v_header.tax_rate, v_header.show_net, v_header.show_subtotals, v_header.stamp_header, true, COALESCE(v_header.show_reform_logo, false), v_header.staff_id, v_header.net_calc_type, v_header.net_perc, v_header.net_amount, v_header.total_with_tax, v_header.project_id, COALESCE(v_header.show_fixed_fees, true), v_header.fixed_fee_config) RETURNING id INTO v_id;
  ELSE
    SELECT id, updated_at INTO v_id, v_current_updated_at FROM public.estimates WHERE id=p_estimate_id AND status='draft' AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '保存できる下書き見積が見つかりません。'; END IF;
    IF p_expected_updated_at IS NOT NULL AND v_current_updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'この見積は、開いたあとにほかの画面で保存されています。上書きを防ぐため保存を止めました。見積を開き直してから編集してください。'
        USING ERRCODE = 'PT409';
    END IF;
    UPDATE public.estimates SET estimate_number = v_header.estimate_number,
      customer_id = v_header.customer_id,
      customer_honorific = v_header.customer_honorific,
      title = v_header.title,
      site_location = v_header.site_location,
      work_period = v_header.work_period,
      issue_date = v_header.issue_date,
      valid_until = v_header.valid_until,
      payment_terms = v_header.payment_terms,
      notes = v_header.notes,
      tax_rate = v_header.tax_rate,
      show_net = v_header.show_net,
      show_subtotals = v_header.show_subtotals,
      stamp_header = v_header.stamp_header,
      show_approver = true,
      show_reform_logo = COALESCE(v_header.show_reform_logo, false),
      staff_id = v_header.staff_id,
      net_calc_type = v_header.net_calc_type,
      net_perc = v_header.net_perc,
      net_amount = v_header.net_amount,
      total_with_tax = v_header.total_with_tax,
      project_id = v_header.project_id,
      show_fixed_fees = COALESCE(v_header.show_fixed_fees, show_fixed_fees),
      fixed_fee_config = CASE WHEN v_has_config THEN v_header.fixed_fee_config ELSE fixed_fee_config END
      WHERE id=v_id;
  END IF;
  v_result := public.save_estimate_items_v2(v_id, p_sheets, p_items);
  SELECT COALESCE(sum(amount),0) INTO v_sum FROM public.estimate_items
    WHERE estimate_id=v_id AND sheet_id=(v_result->'sheet_ids'->>0)::uuid AND item_type IN ('item', 'fixed');
  v_total := v_sum + floor(v_sum * v_header.tax_rate);
  IF v_header.total_with_tax IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION '表紙の合計と明細の合計が一致していません。';
  END IF;
  IF p_submit THEN
    PERFORM set_config('app.estimates_save_rpc','1',true);
    UPDATE public.estimates SET status='pending', approver_staff_id=p_approver_staff_id WHERE id=v_id;
    PERFORM set_config('app.estimates_save_rpc','0',true);
  END IF;
  SELECT updated_at INTO v_updated_at FROM public.estimates WHERE id=v_id;
  RETURN v_result || jsonb_build_object('id',v_id,'status',CASE WHEN p_submit THEN 'pending' ELSE 'draft' END,
                                        'updated_at',v_updated_at);
END;
$_$;

ALTER FUNCTION "public"."save_estimate_v3"("p_estimate_id" bigint, "p_header" "jsonb", "p_sheets" "jsonb", "p_items" "jsonb", "p_submit" boolean, "p_approver_staff_id" integer, "p_expected_updated_at" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_paid_leave_grant"("p_worker_id" bigint, "p_grant_date" "date", "p_days" numeric, "p_source" "text", "p_status" "text" DEFAULT 'confirmed'::"text", "p_basis" "jsonb" DEFAULT NULL::"jsonb", "p_note" "text" DEFAULT NULL::"text", "p_expires_on" "date" DEFAULT NULL::"date", "p_pre_system_taken_days" numeric DEFAULT 0) RETURNS bigint
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."save_paid_leave_grant"("p_worker_id" bigint, "p_grant_date" "date", "p_days" numeric, "p_source" "text", "p_status" "text", "p_basis" "jsonb", "p_note" "text", "p_expires_on" "date", "p_pre_system_taken_days" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_worker_day_leave"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date", "p_entries" "jsonb", "p_reason" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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
  v_office boolean := public.is_office_or_admin();
  v_today date := public._today_jst();
  v_start date := (SELECT s.paid_leave_requests_start_on FROM system_settings s WHERE s.id = 1);
  v_available numeric;
BEGIN
  IF public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false) THEN
    SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
      FROM public._effective_worker(p_worker_id, p_worker_name) e;
  ELSIF p_worker_id IS NOT NULL AND p_worker_id = public.current_employee_id() THEN
    -- 社員につながった閲覧などの担当者は、自分の休みだけ入れられる（前の事前の申請 request_paid_leave と同じく、社員なら役割を問わない）
    SELECT w.id, NULLIF(btrim(w.name), '') INTO v_worker_id, v_worker FROM "Workers" w WHERE w.id = p_worker_id;
  ELSE
    RAISE EXCEPTION '休みを登録する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF v_worker_id IS NULL OR v_worker IS NULL OR p_date IS NULL OR jsonb_typeof(v_entries) <> 'array' THEN
    RAISE EXCEPTION '休みの登録内容が不正です。' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_declared_worker(v_worker_id, v_worker) THEN
    RAISE EXCEPTION '作業員の ID と名前が一致しません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = v_worker_id AND w.subcontractor_id IS NULL) THEN
    RAISE EXCEPTION '作業員が見つかりません。' USING ERRCODE = '22023';
  END IF;

  -- 作業員本人が選べる日は、過去 60 日から 1 年先まで（G9。代理入力の担当者・事務所は制限しない）
  IF NOT v_office AND (p_date < v_today - 60 OR p_date > v_today + 365) THEN
    RAISE EXCEPTION '休みの画面から入れられるのは % から % までの日です。それ以外の日は事務所に連絡してください。',
      v_today - 60, v_today + 365 USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));
  -- 有給の申請に付ける理由（同期トリガーが読む。この取引の中だけ）
  PERFORM set_config('app.paid_leave_reason', COALESCE(btrim(p_reason), ''), true);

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
      -- 今日以後の有給は、使える残り（承認待ちを引いた分）が足りなければ入れられない（G2a）。
      -- 過去の日は休んだ事実を残すため止めず、承認者に知らせる（同期トリガーが残り不足の印を付ける）
      IF p_date >= v_today AND (v_start IS NULL OR p_date >= v_start) THEN
        v_available := public._paid_leave_available(v_worker_id, p_date);
        IF v_available < public._leave_weight(v_title) THEN
          RAISE EXCEPTION '有給の残りが足りません（% の使える残り % 日）。', p_date, v_available USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;

    SELECT COALESCE(max(a.assignment_order), 0) + 1 INTO v_order
      FROM "Assignments" a
     WHERE a."workerId" = v_worker_id AND a.date = p_date;

    INSERT INTO "Assignments" (date, "workerId", "projectId", "projectTaskId", title, assignment_order, substitute_for_date)
    VALUES (p_date, v_worker_id, NULL, NULL, v_title, v_order, v_sub);
  END LOOP;

  PERFORM set_config('app.paid_leave_reason', '', true);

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

ALTER FUNCTION "public"."save_worker_day_leave"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date", "p_entries" "jsonb", "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_worker_departure"("p_worker_name" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone, "p_expected_updated_at" timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_worker text := NULLIF(btrim(p_worker_name), '');
  v_current public."WorkerDailyDepartures";
  v_old_project bigint;
  v_project bigint;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '出発時間を直す権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF v_worker IS NULL OR p_date IS NULL OR (p_departure_time IS NOT NULL AND p_project_id IS NULL) THEN
    RAISE EXCEPTION '出発時間の内容が不正です。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_current FROM public."WorkerDailyDepartures"
   WHERE worker_name = v_worker AND date = p_date FOR UPDATE;
  IF v_current.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION '他の人が先にこの日の出発時間を直しました。読み込み直してから、もう一度入力してください。'
      USING ERRCODE = 'PT409';
  END IF;

  v_old_project := public._put_worker_departure(v_worker, p_date, p_project_id, p_departure_time);

  FOREACH v_project IN ARRAY ARRAY_REMOVE(ARRAY[v_old_project, p_project_id], NULL) LOOP
    PERFORM public._sync_overtime_approval_from_records(v_project, v_worker, p_date, NULL);
  END LOOP;

  RETURN (SELECT to_jsonb(d) FROM public."WorkerDailyDepartures" d
           WHERE d.worker_name = v_worker AND d.date = p_date);
END;
$$;

ALTER FUNCTION "public"."save_worker_departure"("p_worker_name" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone, "p_expected_updated_at" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_worker_leave_range"("p_worker_id" bigint, "p_worker_name" "text", "p_dates" "date"[], "p_reason" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
  v_office boolean := public.is_office_or_admin();
  v_today date := public._today_jst();
  v_start date := (SELECT s.paid_leave_requests_start_on FROM system_settings s WHERE s.id = 1);
  v_dates date[];
  v_n integer;
  v_date date;
  v_future integer;
  v_first_future date;
  v_available numeric;
  v_order bigint;
  v_group uuid;
  v_ids bigint[];
BEGIN
  SELECT t.worker_id, t.worker_name INTO v_worker_id, v_worker FROM public._leave_target_worker(p_worker_id, p_worker_name) t;

  SELECT array_agg(DISTINCT d ORDER BY d) INTO v_dates FROM unnest(COALESCE(p_dates, ARRAY[]::date[])) d WHERE d IS NOT NULL;
  v_n := COALESCE(cardinality(v_dates), 0);
  IF v_n = 0 THEN
    RAISE EXCEPTION '有給を入れる日を選んでください。' USING ERRCODE = '22023';
  END IF;
  IF v_dates[v_n] - v_dates[1] + 1 > 31 THEN
    RAISE EXCEPTION '期間でまとめて入れられるのは 31 日までです。' USING ERRCODE = '22023';
  END IF;
  -- 作業員本人が選べる日は、過去 60 日から 1 年先まで（C8。代理入力の担当者・事務所は制限しない）
  IF NOT v_office AND (v_dates[1] < v_today - 60 OR v_dates[v_n] > v_today + 365) THEN
    RAISE EXCEPTION '休みの画面から入れられるのは % から % までの日です。それ以外の日は事務所に連絡してください。',
      v_today - 60, v_today + 365 USING ERRCODE = '22023';
  END IF;

  -- 1 日の保存と同じ鍵で、同じ人の休みの保存を順に並べる
  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));

  FOREACH v_date IN ARRAY v_dates LOOP
    IF public._is_non_working_day(v_date) THEN
      RAISE EXCEPTION '% は会社の休みです。期間の入力では有給にできません。', v_date USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM "Assignments" a
                WHERE a."workerId" = v_worker_id AND a.date = v_date AND a."projectId" IS NULL
                  AND public._leave_weight(a.title) IS NOT NULL) THEN
      RAISE EXCEPTION '% にはもう休みが入っています。画面を読み込み直してください。', v_date USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- 今日以後の日の合計を、使える残りと先に比べる（C1・C8。過去の日は止めず、承認者に知らせる）
  SELECT count(*), min(d) INTO v_future, v_first_future
    FROM unnest(v_dates) d WHERE d >= v_today AND (v_start IS NULL OR d >= v_start);
  IF v_future > 0 THEN
    v_available := public._paid_leave_available(v_worker_id, v_first_future);
    IF v_available < v_future THEN
      RAISE EXCEPTION '有給の残りが足りません（今日以後の % 日に対して、使える残りは % 日です）。', v_future, trim_scale(v_available)
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_n >= 2 THEN
    v_group := gen_random_uuid();
  END IF;
  -- 同期トリガーが読む（申請の理由とまとめ番号）。まとめ番号の通知止め（app.paid_leave_batch）は取引の終わりまで残す
  PERFORM set_config('app.paid_leave_reason', COALESCE(btrim(p_reason), ''), true);
  PERFORM set_config('app.paid_leave_group', COALESCE(v_group::text, ''), true);
  PERFORM set_config('app.paid_leave_batch', COALESCE(v_group::text, ''), true);

  FOREACH v_date IN ARRAY v_dates LOOP
    -- 付与の期限をまたぐ期間のため、1 日ずつも確かめる（前の日の申請は承認待ちとして引かれている）
    IF v_date >= v_today AND (v_start IS NULL OR v_date >= v_start) THEN
      v_available := public._paid_leave_available(v_worker_id, v_date);
      IF v_available < 1 THEN
        RAISE EXCEPTION '有給の残りが足りません（% の使える残り % 日）。', v_date, trim_scale(v_available) USING ERRCODE = '22023';
      END IF;
    END IF;
    SELECT COALESCE(max(a.assignment_order), 0) + 1 INTO v_order
      FROM "Assignments" a WHERE a."workerId" = v_worker_id AND a.date = v_date;
    INSERT INTO "Assignments" (date, "workerId", "projectId", "projectTaskId", title, assignment_order)
    VALUES (v_date, v_worker_id, NULL, NULL, '有給', v_order);
  END LOOP;

  PERFORM set_config('app.paid_leave_reason', '', true);
  PERFORM set_config('app.paid_leave_group', '', true);

  IF v_group IS NOT NULL THEN
    SELECT array_agg(r.id) INTO v_ids FROM paid_leave_requests r WHERE r.group_id = v_group;
    BEGIN
      PERFORM public._notify_paid_leave_pending_many(v_ids);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('group_id', v_group, 'dates', to_jsonb(v_dates));
END;
$$;

ALTER FUNCTION "public"."save_worker_leave_range"("p_worker_id" bigint, "p_worker_name" "text", "p_dates" "date"[], "p_reason" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."search_estimate_item_suggestions"("p_query" "text", "p_limit" integer DEFAULT 10) RETURNS TABLE("name" "text", "spec" "text", "unit" "text", "unit_price" numeric, "use_count" bigint, "last_used" "date")
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  WITH q AS (
    SELECT btrim(coalesce(p_query, '')) AS s
  ),
  src AS (
    SELECT
      btrim(i.name)                   AS name,
      coalesce(btrim(i.spec), '')     AS spec,
      coalesce(btrim(i.unit), '')     AS unit,
      i.unit_price::numeric           AS unit_price,
      e.issue_date::date              AS issue_date,
      i.created_at,
      i.id
    FROM public.estimate_items i
    JOIN public.estimates e ON e.id = i.estimate_id
    CROSS JOIN q
    WHERE char_length(q.s) >= 2
      AND e.deleted_at IS NULL
      AND i.item_type = 'item'
      AND (i.category_symbol IS NULL OR i.category_symbol NOT IN ('__comment__', '__blank__'))
      AND i.linked_sheet_id IS NULL
      AND i.linked_category_item_id IS NULL
      AND btrim(coalesce(i.name, '')) <> ''
      AND strpos(lower(i.name), lower(q.s)) > 0
  ),
  grouped AS (
    SELECT DISTINCT ON (name, spec, unit)
      name, spec, unit, unit_price,
      issue_date AS last_used,
      count(*) OVER (PARTITION BY name, spec, unit) AS use_count
    FROM src
    ORDER BY name, spec, unit, issue_date DESC NULLS LAST, created_at DESC, id DESC
  )
  SELECT g.name, g.spec, g.unit, g.unit_price, g.use_count, g.last_used
  FROM grouped g
  ORDER BY g.last_used DESC NULLS LAST, g.use_count DESC, g.name
  LIMIT least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

ALTER FUNCTION "public"."search_estimate_item_suggestions"("p_query" "text", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."staff_id_for_auth_user"("p_auth_user_id" "uuid") RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT id FROM office_staff WHERE auth_user_id = p_auth_user_id LIMIT 1;
$$;

ALTER FUNCTION "public"."staff_id_for_auth_user"("p_auth_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."subcontractor_record_prepare"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_sub public."Subcontractors"%ROWTYPE;
  v_contract public."SubcontractContracts"%ROWTYPE;
  v_explicit_sub boolean;
  v_sub_changed boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_explicit_sub := NEW.subcontractor_id IS NOT NULL;
  ELSE
    v_explicit_sub := NEW.subcontractor_id IS DISTINCT FROM OLD.subcontractor_id;
  END IF;

  IF v_explicit_sub AND NEW.subcontractor_id IS NOT NULL THEN
    -- 会社が明示された: 会社マスタの名前で company_name を揃える
    SELECT * INTO v_sub FROM public."Subcontractors" WHERE id = NEW.subcontractor_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '下請け会社が見つかりません (id=%)。', NEW.subcontractor_id;
    END IF;
    NEW.company_name := v_sub.name;
    v_sub_changed := true;
  ELSIF TG_OP = 'INSERT' OR NEW.company_name IS DISTINCT FROM OLD.company_name THEN
    -- 会社名から照合する（一致しなければ NULL）。subcontractor_id を NULL に戻す更新（会社の紐づけを外す）では、
    -- 会社名が同じなら照合し直さず、未紐づけのままにする
    SELECT * INTO v_sub FROM public."Subcontractors"
     WHERE public.normalize_company_name(name) = public.normalize_company_name(NEW.company_name)
       AND public.normalize_company_name(NEW.company_name) <> ''
     LIMIT 1;
    IF FOUND THEN
      NEW.subcontractor_id := v_sub.id;
      NEW.company_name := v_sub.name;
    ELSE
      NEW.subcontractor_id := NULL;
    END IF;
    v_sub_changed := TG_OP = 'INSERT' OR NEW.subcontractor_id IS DISTINCT FROM OLD.subcontractor_id;
  END IF;

  IF NEW.subcontractor_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- 請負期間内の記録は常用の原価に入らないので、契約の確保と単価コピーは不要（単価は 0 のまま）。
  -- 請負契約の削除・期間の変更や、記録の日付の変更で期間の外に出たときは、単価 0 の記録がここを通り直して単価を得る
  -- （請負契約の変更は reprice_records_after_ukeoi_change が記録を更新し直す）。
  IF public._subcontractor_in_ukeoi(NEW.project_id::bigint, NEW.subcontractor_id, NEW.date) THEN
    RETURN NEW;
  END IF;

  IF NOT (TG_OP = 'INSERT' OR v_sub_changed OR NEW.date IS DISTINCT FROM OLD.date OR COALESCE(NEW.unit_price, 0) = 0) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_contract FROM public."SubcontractContracts"
   WHERE project_id = NEW.project_id::bigint AND subcontractor_id = NEW.subcontractor_id AND type = '常用'
   FOR SHARE;
  IF NOT FOUND THEN
    IF v_sub.id IS NULL THEN
      SELECT * INTO v_sub FROM public."Subcontractors" WHERE id = NEW.subcontractor_id;
    END IF;
    INSERT INTO public."SubcontractContracts" (project_id, subcontractor_id, type, unit_price, needs_review)
    VALUES (NEW.project_id::bigint, NEW.subcontractor_id, '常用', v_sub.standard_unit_price, true)
    ON CONFLICT (project_id, subcontractor_id) WHERE type = '常用' DO NOTHING;
    SELECT * INTO v_contract FROM public."SubcontractContracts"
     WHERE project_id = NEW.project_id::bigint AND subcontractor_id = NEW.subcontractor_id AND type = '常用'
     FOR SHARE;
  END IF;

  -- 会社が別の会社に変わる UPDATE では常に再コピーする。未紐づけ（NULL）から紐づく場合は、入っている単価を残す
  IF FOUND AND (COALESCE(NEW.unit_price, 0) = 0
                OR (TG_OP = 'UPDATE' AND v_sub_changed AND OLD.subcontractor_id IS NOT NULL)) THEN
    NEW.unit_price := COALESCE(v_contract.unit_price, 0);
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."subcontractor_record_prepare"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."sync_paid_leave_from_assignment"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."sync_paid_leave_from_assignment"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."sync_password_fingerprint"("p_auth_user_id" "uuid") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  INSERT INTO password_change_log_state (auth_user_id, password_fingerprint, updated_at)
  SELECT id, encode(sha256(convert_to(COALESCE(encrypted_password, ''), 'UTF8')), 'hex'), now()
  FROM auth.users WHERE id = p_auth_user_id
  ON CONFLICT (auth_user_id) DO UPDATE
    SET password_fingerprint = EXCLUDED.password_fingerprint,
        updated_at = EXCLUDED.updated_at;
$$;

ALTER FUNCTION "public"."sync_password_fingerprint"("p_auth_user_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."sync_subcontractor_worker"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  PERFORM set_config('app.bypass_subcontractor_sync', 'on', true);

  IF TG_OP = 'INSERT' THEN
    IF coalesce(current_setting('app.skip_subcontractor_worker_create', true), 'off') <> 'on' THEN
      INSERT INTO public."Workers" (name, worker_type, display_order, show_in_assignment, subcontractor_id)
      VALUES (
        NEW.name,
        '作業員',
        COALESCE((SELECT max(display_order) FROM public."Workers"), 0) + 1,
        NEW.show_in_assignment AND NEW.active,
        NEW.id
      );
    END IF;
  ELSE
    IF NEW.name IS DISTINCT FROM OLD.name
       OR NEW.show_in_assignment IS DISTINCT FROM OLD.show_in_assignment
       OR NEW.active IS DISTINCT FROM OLD.active THEN
      UPDATE public."Workers"
         SET name = NEW.name,
             show_in_assignment = NEW.show_in_assignment AND NEW.active
       WHERE subcontractor_id = NEW.id;
    END IF;
    -- 日報の記録の会社名（表示用コピー）も最新の名前にする
    IF NEW.name IS DISTINCT FROM OLD.name THEN
      UPDATE public."SubcontractorRecords"
         SET company_name = NEW.name
       WHERE subcontractor_id = NEW.id;
    END IF;
  END IF;

  PERFORM set_config('app.bypass_subcontractor_sync', 'off', true);
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."sync_subcontractor_worker"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."unlink_worker_login"("p_caller" "uuid", "p_worker_id" bigint) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_target "Workers"%ROWTYPE;
BEGIN
  v_target := public.assert_can_manage_worker_login(p_caller, p_worker_id, true);
  IF v_target.auth_user_id IS NULL THEN
    RAISE EXCEPTION 'この作業員にはログインがありません。' USING ERRCODE = '22023';
  END IF;
  IF v_target.auth_user_id = p_caller THEN
    RAISE EXCEPTION '自分自身のログインは外せません。' USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('app.bypass_worker_protect_trigger', 'on', true);
  UPDATE "Workers" SET auth_user_id = NULL WHERE id = p_worker_id;
  PERFORM set_config('app.bypass_worker_protect_trigger', 'off', true);

  RETURN v_target.auth_user_id;
END;
$$;

ALTER FUNCTION "public"."unlink_worker_login"("p_caller" "uuid", "p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_estimate_fixed_fee_defaults"("p_settings" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '法定福利費・安全費の設定を変えられるのは事務と管理者だけです。' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_settings->'welfare_rows') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_settings->'labor_rate') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_settings->'safety_rate') IS DISTINCT FROM 'number'
     OR (p_settings->>'labor_rate')::numeric NOT BETWEEN 0 AND 100
     OR (p_settings->>'safety_rate')::numeric NOT BETWEEN 0 AND 100 THEN
    RAISE EXCEPTION '率は 0〜100 の数で入れてください。';
  END IF;
  UPDATE public.system_settings
     SET est_fixed_fee_defaults = p_settings, updated_at = now()
   WHERE id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'システム設定の行が見つかりません。'; END IF;
END;
$$;

ALTER FUNCTION "public"."update_estimate_fixed_fee_defaults"("p_settings" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."withdraw_paid_leave"("p_request_id" bigint) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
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

ALTER FUNCTION "public"."withdraw_paid_leave"("p_request_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."worker_ban_state"("p_caller" "uuid", "p_worker_id" bigint) RETURNS TABLE("auth_user_id" "uuid", "should_ban" boolean, "shared" boolean)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
#variable_conflict use_column
DECLARE
  v_caller_role text;
  v_target "Workers"%ROWTYPE;
BEGIN
  SELECT role INTO v_caller_role FROM office_staff WHERE auth_user_id = p_caller;
  IF v_caller_role IS NULL OR v_caller_role NOT IN ('admin', 'system_admin', 'office') THEN
    RAISE EXCEPTION 'この操作には事務以上の権限が必要です。' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_target FROM "Workers" WHERE id = p_worker_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の作業員が見つかりません。' USING ERRCODE = 'P0002';
  END IF;

  auth_user_id := v_target.auth_user_id;
  should_ban := NULLIF(btrim(v_target.resignation_date::text), '') IS NOT NULL;
  shared := v_target.auth_user_id IS NOT NULL AND public.staff_id_for_auth_user(v_target.auth_user_id) IS NOT NULL;
  RETURN NEXT;
END;
$$;

ALTER FUNCTION "public"."worker_ban_state"("p_caller" "uuid", "p_worker_id" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."worker_id_for_auth_user"("p_auth_user_id" "uuid") RETURNS bigint
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT id FROM "Workers" WHERE auth_user_id = p_auth_user_id LIMIT 1;
$$;

ALTER FUNCTION "public"."worker_id_for_auth_user"("p_auth_user_id" "uuid") OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."AssignmentCellComments" (
    "id" bigint NOT NULL,
    "project_id" bigint NOT NULL,
    "date" "date" NOT NULL,
    "comment" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "assignment_cell_comments_not_blank" CHECK (("length"("btrim"("comment")) > 0))
);

ALTER TABLE "public"."AssignmentCellComments" OWNER TO "postgres";

COMMENT ON TABLE "public"."AssignmentCellComments" IS '配置表バーチャートのセル（案件×日付）に付けるコメント';

ALTER TABLE "public"."AssignmentCellComments" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."AssignmentCellComments_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."Assignments" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "projectTaskId" bigint,
    "workerId" bigint,
    "date" "date",
    "projectId" bigint,
    "title" "text",
    "assignment_order" bigint,
    "substitute_for_date" "date",
    "planned_count" numeric,
    CONSTRAINT "assignments_planned_count_nonneg" CHECK ((("planned_count" IS NULL) OR ("planned_count" >= (0)::numeric))),
    CONSTRAINT "assignments_substitute_for_date_check" CHECK ((("substitute_for_date" IS NULL) OR (("projectId" IS NULL) AND ("title" = ANY (ARRAY['振休'::"text", '振休(午前)'::"text", '振休(午後)'::"text"])))))
);

ALTER TABLE "public"."Assignments" OWNER TO "postgres";

COMMENT ON COLUMN "public"."Assignments"."substitute_for_date" IS '振休の振替元（休業日に出勤した日）。振休・振休(午前)・振休(午後)の行だけで使う。日報画面からの振休では必須';

ALTER TABLE "public"."Assignments" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Assignments_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."CertificationNames" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."CertificationNames" OWNER TO "postgres";

ALTER TABLE "public"."CertificationNames" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."CertificationNames_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."CompanyHolidays" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "date" "date" NOT NULL,
    "description" "text"
);

ALTER TABLE "public"."CompanyHolidays" OWNER TO "postgres";

ALTER TABLE "public"."CompanyHolidays" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."CompanyHolidays_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."Customers" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "name" "text",
    "address" "text",
    "contactPerson" "text",
    "phone" "text"
);

ALTER TABLE "public"."Customers" OWNER TO "postgres";

ALTER TABLE "public"."Customers" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Customers_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."InventoryItems" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "detail" "text",
    "warehouse_id" bigint,
    "shelf_code" "text",
    "slot_number" integer,
    "quantity" numeric DEFAULT 0 NOT NULL,
    "category" "text",
    "recorded_date" "date",
    "worker_id" bigint,
    "recorded_by" "text",
    "image_url_1" "text",
    "image_url_2" "text",
    "image_url_3" "text",
    "appsheet_id" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."InventoryItems" OWNER TO "postgres";

ALTER TABLE "public"."InventoryItems" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."InventoryItems_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."OvertimeApprovals" (
    "id" bigint NOT NULL,
    "project_id" bigint NOT NULL,
    "worker_name" "text" NOT NULL,
    "date" "date" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "requested_hours" numeric DEFAULT 0 NOT NULL,
    "approved_hours" numeric,
    "reason" "text",
    "approved_by" "text",
    "approved_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "acknowledged_at" timestamp with time zone,
    "requested_early_hours" numeric DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."OvertimeApprovals" OWNER TO "postgres";

COMMENT ON COLUMN "public"."OvertimeApprovals"."acknowledged_at" IS '承認されたことを申請者本人が作業員画面で確認した日時。NULL かつ承認済みなら、お知らせを表示する';

COMMENT ON COLUMN "public"."OvertimeApprovals"."requested_early_hours" IS 'requested_hours のうち、承認が要る早出（作業・移動）の時間。残りが終業後の残業';

ALTER TABLE "public"."OvertimeApprovals" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."OvertimeApprovals_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."ProjectSuspensions" (
    "id" integer NOT NULL,
    "project_id" integer NOT NULL,
    "start_date" "date" NOT NULL,
    "end_date" "date" NOT NULL,
    "reason" "text" DEFAULT ''::"text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."ProjectSuspensions" OWNER TO "postgres";

CREATE SEQUENCE IF NOT EXISTS "public"."ProjectSuspensions_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE "public"."ProjectSuspensions_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."ProjectSuspensions_id_seq" OWNED BY "public"."ProjectSuspensions"."id";

ALTER TABLE "public"."ProjectTasks" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."ProjectTasks_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."Projects" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "name" "text",
    "order" bigint NOT NULL,
    "startDate" "date",
    "endDate" "date",
    "estimatedAmount" bigint,
    "finalAmount" bigint,
    "taxAmount" bigint,
    "isPaid" boolean,
    "estimatePdfUrl" "text",
    "contractPdfUrl" "text",
    "status" "text",
    "customerId" bigint,
    "display_order" bigint,
    "bar_color" "text",
    "foreman_worker_id" bigint,
    "is_prime_contractor" boolean DEFAULT false,
    "show_on_home" boolean DEFAULT true,
    "short_name" "text",
    "assignment_target_ninku" integer,
    "site_address" "text",
    "site_distance_km" numeric,
    "travel_minutes" integer,
    "work_start_allowed_time" time without time zone,
    "site_manager_1_worker_id" bigint,
    "site_manager_2_worker_id" bigint,
    "site_manager_3_worker_id" bigint,
    "site_manager_4_worker_id" bigint,
    "actual_departure_time" time without time zone,
    "project_code" "text",
    "contract_amount" bigint,
    CONSTRAINT "projects_actual_departure_time_check" CHECK ((("actual_departure_time" IS NULL) OR ("actual_departure_time" < '08:00:00'::time without time zone))),
    CONSTRAINT "projects_assignment_target_ninku_nonnegative" CHECK (("assignment_target_ninku" >= 0)),
    CONSTRAINT "projects_contract_amount_check" CHECK ((("contract_amount" IS NULL) OR ("contract_amount" >= 0))),
    CONSTRAINT "projects_site_distance_km_check" CHECK ((("site_distance_km" IS NULL) OR ("site_distance_km" >= (0)::numeric))),
    CONSTRAINT "projects_site_managers_distinct_check" CHECK ("public"."_nonnull_all_distinct"(ARRAY["foreman_worker_id", "site_manager_1_worker_id", "site_manager_2_worker_id", "site_manager_3_worker_id", "site_manager_4_worker_id"])),
    CONSTRAINT "projects_site_managers_packed_check" CHECK (((("site_manager_2_worker_id" IS NULL) OR ("site_manager_1_worker_id" IS NOT NULL)) AND (("site_manager_3_worker_id" IS NULL) OR ("site_manager_2_worker_id" IS NOT NULL)) AND (("site_manager_4_worker_id" IS NULL) OR ("site_manager_3_worker_id" IS NOT NULL)))),
    CONSTRAINT "projects_travel_minutes_check" CHECK ((("travel_minutes" IS NULL) OR (("travel_minutes" >= 1) AND ("travel_minutes" <= 600)))),
    CONSTRAINT "projects_work_start_allowed_time_check" CHECK ((("work_start_allowed_time" IS NULL) OR ("work_start_allowed_time" < '08:00:00'::time without time zone)))
);

ALTER TABLE "public"."Projects" OWNER TO "postgres";

COMMENT ON TABLE "public"."Projects" IS '外部キー設定';

COMMENT ON COLUMN "public"."Projects"."assignment_target_ninku" IS '配置表の目標人工（現場ごとに配置表で直接入力。管理シートの工種の目標時間とは別管理）';

COMMENT ON COLUMN "public"."Projects"."site_address" IS '現場の住所（Google マップの経路リンク用）';

COMMENT ON COLUMN "public"."Projects"."site_distance_km" IS '会社から現場までの距離（km）。記録用';

COMMENT ON COLUMN "public"."Projects"."travel_minutes" IS '会社から現場までの片道の移動時間（分）。NULL でなければ遠方の現場';

COMMENT ON COLUMN "public"."Projects"."work_start_allowed_time" IS '現場での作業開始可能時刻（08:00 より前）。NULL でなければ現場環境の早出あり';

COMMENT ON COLUMN "public"."Projects"."site_manager_1_worker_id" IS '現場管理者 1 番目（管理者の残業の承認者）';

COMMENT ON COLUMN "public"."Projects"."site_manager_2_worker_id" IS '現場管理者 2 番目（残業は 1 番目が承認）';

COMMENT ON COLUMN "public"."Projects"."site_manager_3_worker_id" IS '現場管理者 3 番目（残業は 1 番目が承認）';

COMMENT ON COLUMN "public"."Projects"."site_manager_4_worker_id" IS '現場管理者 4 番目（残業は 1 番目が承認）';

COMMENT ON COLUMN "public"."Projects"."actual_departure_time" IS '遠方の現場の実際の出発時間（会社出発）。NULL なら出発の目安どおり。早出の承認の基準にする';

COMMENT ON COLUMN "public"."Projects"."project_code" IS '工事コード（元のシステムの工事CD。例: 4-006000）。仕入先台帳の行をこのコードで現場に紐付ける。NULL 可・重複不可';

COMMENT ON COLUMN "public"."Projects"."contract_amount" IS '契約金額（税抜・円）。NULL は未入力。管理者・事務だけが読める。projects_directory に足さないこと';

ALTER TABLE "public"."Projects" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Projects_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."PurchaseRecords" (
    "id" bigint NOT NULL,
    "date" "date",
    "project_name" "text",
    "supplier" "text",
    "item_name" "text",
    "note" "text",
    "quantity" numeric,
    "unit" "text",
    "unit_price" numeric,
    "amount" numeric,
    "created_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "paint_product_id" bigint,
    "project_id" bigint
);

ALTER TABLE "public"."PurchaseRecords" OWNER TO "postgres";

COMMENT ON COLUMN "public"."PurchaseRecords"."paint_product_id" IS '塗料製品マスタへの紐付け（新規レコードから設定。過去分はitem_nameのまま）';

COMMENT ON COLUMN "public"."PurchaseRecords"."project_id" IS '現場（Projects.id）への紐付け。NULL は未紐付け。現場を消すと NULL に戻る（工事名 project_name は残る）';

ALTER TABLE "public"."PurchaseRecords" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."PurchaseRecords_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."SubcontractContracts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "project_id" bigint NOT NULL,
    "subcontractor_id" bigint NOT NULL,
    "type" "text" NOT NULL,
    "unit_price" numeric,
    "contract_amount" numeric,
    "scope" "text",
    "start_date" "date",
    "end_date" "date",
    "needs_review" boolean DEFAULT false NOT NULL,
    CONSTRAINT "subcontract_contracts_joyo_check" CHECK ((("type" <> '常用'::"text") OR (("unit_price" IS NOT NULL) AND ("unit_price" >= (0)::numeric)))),
    CONSTRAINT "subcontract_contracts_period_check" CHECK ((("end_date" IS NULL) OR ("start_date" IS NULL) OR ("end_date" >= "start_date"))),
    CONSTRAINT "subcontract_contracts_type_check" CHECK (("type" = ANY (ARRAY['常用'::"text", '請負'::"text"]))),
    CONSTRAINT "subcontract_contracts_ukeoi_check" CHECK ((("type" <> '請負'::"text") OR (("contract_amount" IS NOT NULL) AND ("contract_amount" >= (0)::numeric) AND ("start_date" IS NOT NULL))))
);

ALTER TABLE "public"."SubcontractContracts" OWNER TO "postgres";

COMMENT ON TABLE "public"."SubcontractContracts" IS '下請けの契約（現場×会社）。常用=人工×単価、請負=契約金額（期間内の人数は原価に算入しない）';

CREATE TABLE IF NOT EXISTS "public"."SubcontractorRecords" (
    "id" "uuid" DEFAULT "extensions"."uuid_generate_v4"() NOT NULL,
    "project_id" integer NOT NULL,
    "date" "date" NOT NULL,
    "company_name" "text" NOT NULL,
    "worker_count" numeric NOT NULL,
    "unit_price" numeric DEFAULT 25000 NOT NULL,
    "worker_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "subcontractor_id" bigint
);

ALTER TABLE "public"."SubcontractorRecords" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."Subcontractors" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "name" "text" NOT NULL,
    "standard_unit_price" numeric DEFAULT 0 NOT NULL,
    "show_in_assignment" boolean DEFAULT true NOT NULL,
    "active" boolean DEFAULT true NOT NULL,
    CONSTRAINT "subcontractors_name_not_blank" CHECK (("length"("btrim"("name")) > 0)),
    CONSTRAINT "subcontractors_standard_unit_price_nonneg" CHECK (("standard_unit_price" >= (0)::numeric))
);

ALTER TABLE "public"."Subcontractors" OWNER TO "postgres";

COMMENT ON TABLE "public"."Subcontractors" IS '下請け会社マスタ。配置表用の Workers 行（subcontractor_id）と1対1';

ALTER TABLE "public"."Subcontractors" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Subcontractors_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."SupplierLedgerEntries" (
    "id" bigint NOT NULL,
    "entry_date" "date" NOT NULL,
    "entry_type" "text" DEFAULT '仕入'::"text" NOT NULL,
    "cost_element" "text",
    "supplier_code" "text",
    "supplier_name" "text" NOT NULL,
    "project_code" "text",
    "project_name" "text",
    "project_id" bigint,
    "item_name" "text",
    "spec" "text",
    "quantity" numeric,
    "unit" "text",
    "unit_price" numeric,
    "amount_excl_tax" numeric,
    "tax_amount" numeric,
    "amount_incl_tax" numeric,
    "payment_amount" numeric,
    "source_balance" numeric,
    "paint_product_id" bigint,
    "note" "text",
    "sort_order" integer DEFAULT 0 NOT NULL,
    "source_file" "text",
    "source_row" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "supplier_ledger_entry_type_check" CHECK (("entry_type" = ANY (ARRAY['仕入'::"text", '振込'::"text", '現金'::"text", '手形'::"text", '相殺'::"text", '値引き'::"text", 'その他'::"text"]))),
    CONSTRAINT "supplier_ledger_supplier_name_not_blank" CHECK (("btrim"("supplier_name") <> ''::"text"))
);

ALTER TABLE "public"."SupplierLedgerEntries" OWNER TO "postgres";

COMMENT ON TABLE "public"."SupplierLedgerEntries" IS '仕入先台帳。元のシステムの仕入明細表・仕入先台帳を原文のまま 1 行ずつ持つ（docs/specs/supplier-ledger.md）';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."entry_type" IS '区分: 仕入 / 振込 / 現金 / 手形 / 相殺 / 値引き / その他';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."cost_element" IS '要素: 材料費 / 経費 / 外注費 など（原文）';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."project_code" IS '工事CD（原文。数値も文字列で持つ）';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."project_id" IS '工事CDが一致した現場。NULL は未紐付け（在庫分など）';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."payment_amount" IS '支払金額（振込・現金・手形などの行）';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."source_balance" IS '元データの差引残高。照合用（画面の残高は計算で出す）';

COMMENT ON COLUMN "public"."SupplierLedgerEntries"."sort_order" IS '同じ仕入先・同じ日付の中の並び（元の台帳の順）';

ALTER TABLE "public"."SupplierLedgerEntries" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."SupplierLedgerEntries_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."TaskRecords" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "date" "date" NOT NULL,
    "project_id" bigint NOT NULL,
    "project_task_id" bigint NOT NULL,
    "worker_name" "text" NOT NULL,
    "hours" double precision DEFAULT '0'::double precision NOT NULL,
    "note" "text",
    "overtime_hours" numeric DEFAULT 0 NOT NULL,
    "start_time" time without time zone,
    "end_time" time without time zone,
    "work_allowance" boolean DEFAULT false,
    "early_overtime_hours" numeric DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "early_unapproved_hours" numeric DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."TaskRecords" OWNER TO "postgres";

COMMENT ON TABLE "public"."TaskRecords" IS '実績記録用テーブル';

COMMENT ON COLUMN "public"."TaskRecords"."early_overtime_hours" IS '承認不要の早出（時間）。適用開始日以降は、作業開始可能時刻から 08:00 までの分だけ。DB のトリガーが求める';

COMMENT ON COLUMN "public"."TaskRecords"."updated_at" IS '最後に更新した日時（楽観ロック用。UPDATE のたびにトリガーで入れる）';

COMMENT ON COLUMN "public"."TaskRecords"."early_unapproved_hours" IS '承認が要る早出（時間）。08:00 より前の分のうち承認不要に入らなかった分。DB のトリガーが求める';

ALTER TABLE "public"."TaskRecords" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."TaskRecords_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."Warehouses" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "map_image_url" "text",
    "display_order" integer,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."Warehouses" OWNER TO "postgres";

ALTER TABLE "public"."Warehouses" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."Warehouses_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."WorkAllowanceApprovals" (
    "id" bigint NOT NULL,
    "project_id" bigint NOT NULL,
    "worker_name" "text" NOT NULL,
    "date" "date" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "task_names" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "approved_task_names" "text"[],
    "approved_by" "text",
    "approved_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "acknowledged_at" timestamp with time zone
);

ALTER TABLE "public"."WorkAllowanceApprovals" OWNER TO "postgres";

COMMENT ON COLUMN "public"."WorkAllowanceApprovals"."acknowledged_at" IS '承認されたことを申請者本人が作業員画面で確認した日時。NULL かつ承認済みなら、お知らせを表示する';

ALTER TABLE "public"."WorkAllowanceApprovals" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."WorkAllowanceApprovals_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."WorkerCertifications" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "workerId" bigint,
    "name" "text",
    "acquisitionDate" "date",
    "expiryDate" "date",
    "registrationNumber" "text"
);

ALTER TABLE "public"."WorkerCertifications" OWNER TO "postgres";

ALTER TABLE "public"."WorkerCertifications" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."WorkerCertifications_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."WorkerDailyBreakSettings" (
    "worker_name" "text" NOT NULL,
    "date" "date" NOT NULL,
    "break_durations" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "worker_daily_break_settings_array" CHECK (("jsonb_typeof"("break_durations") = 'array'::"text"))
);

ALTER TABLE "public"."WorkerDailyBreakSettings" OWNER TO "postgres";

COMMENT ON TABLE "public"."WorkerDailyBreakSettings" IS '作業員・日付単位の日報用休憩時間設定（標準休憩の短縮・取得なし）';

CREATE TABLE IF NOT EXISTS "public"."WorkerDailyDepartures" (
    "worker_name" "text" NOT NULL,
    "date" "date" NOT NULL,
    "project_id" bigint NOT NULL,
    "departure_time" time without time zone NOT NULL,
    "travel_hours" numeric DEFAULT 0 NOT NULL,
    "early_ok_hours" numeric DEFAULT 0 NOT NULL,
    "early_unapproved_hours" numeric DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."WorkerDailyDepartures" OWNER TO "postgres";

COMMENT ON TABLE "public"."WorkerDailyDepartures" IS '会社を出た時刻（遠方の現場の早出）。作業員×日付で 1 行。時間の列は DB が求める。書き込みは save_daily_report / save_worker_departure だけ';

ALTER TABLE "public"."Workers" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."Workers_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."coating_system_abbreviations" (
    "coating_system_id" bigint NOT NULL,
    "abbreviation_id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."coating_system_abbreviations" OWNER TO "postgres";

COMMENT ON TABLE "public"."coating_system_abbreviations" IS '仕様と略号の対応（多対多）';

CREATE TABLE IF NOT EXISTS "public"."coating_system_steps" (
    "id" bigint NOT NULL,
    "coating_system_id" bigint NOT NULL,
    "step_order" integer NOT NULL,
    "process_role_id" bigint NOT NULL,
    "product_id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "coat_count" integer DEFAULT 1 NOT NULL
);

ALTER TABLE "public"."coating_system_steps" OWNER TO "postgres";

COMMENT ON TABLE "public"."coating_system_steps" IS '塗装仕様の構成行（工程順に採用する製品を定義）';

COMMENT ON COLUMN "public"."coating_system_steps"."coat_count" IS '当該工程の塗回数。見積計算用';

ALTER TABLE "public"."coating_system_steps" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."coating_system_steps_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."coating_system_variants" (
    "id" bigint NOT NULL,
    "coating_system_id" bigint NOT NULL,
    "finish_type" "text",
    "application_method" "text",
    "joint_type" "text",
    "area_min" numeric,
    "area_max" numeric,
    "material_labor_price" numeric,
    "process_count" integer,
    "jis_a6909_compliant" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."coating_system_variants" OWNER TO "postgres";

COMMENT ON TABLE "public"."coating_system_variants" IS '塗装仕様の価格分岐（材工価格・工程数・JIS A 6909適合）';

COMMENT ON COLUMN "public"."coating_system_variants"."material_labor_price" IS '材工価格（円/㎡）';

COMMENT ON COLUMN "public"."coating_system_variants"."process_count" IS '工程数。coat_count の合計では導出できないため価格表からの転記値を保持する';

ALTER TABLE "public"."coating_system_variants" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."coating_system_variants_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."coating_systems" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "target_use" "text",
    "description" "text",
    "deleted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "primary_product_id" bigint
);

ALTER TABLE "public"."coating_systems" OWNER TO "postgres";

COMMENT ON TABLE "public"."coating_systems" IS '塗装仕様（組み合わせレシピ）マスタ。例: Rc-Ⅰ、住宅屋根用フッ素系';

COMMENT ON COLUMN "public"."coating_systems"."target_use" IS '対象用途の説明（自由記述。将来 paint_classification_tags の「用途系統」軸への置き換えを検討）';

COMMENT ON COLUMN "public"."coating_systems"."primary_product_id" IS 'この仕様を代表する製品（上塗材など）。製品から関連する下塗材を辿るために使う';

ALTER TABLE "public"."coating_systems" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."coating_systems_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."cost_settings" (
    "id" integer DEFAULT 1 NOT NULL,
    "hourly_wage" integer NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "cost_settings_hourly_wage_check" CHECK (("hourly_wage" >= 0)),
    CONSTRAINT "cost_settings_id_check" CHECK (("id" = 1))
);

ALTER TABLE "public"."cost_settings" OWNER TO "postgres";

COMMENT ON TABLE "public"."cost_settings" IS '原価の設定（id=1 の固定 1 行）。管理者・事務だけが読める';

COMMENT ON COLUMN "public"."cost_settings"."hourly_wage" IS '人工単価（円/時間）';

CREATE TABLE IF NOT EXISTS "public"."departments" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "parent_id" bigint,
    "head_worker_id" bigint,
    "head_title" "text",
    "display_order" integer DEFAULT 0 NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "departments_check" CHECK ((("parent_id" IS NULL) OR ("parent_id" <> "id"))),
    CONSTRAINT "departments_name_check" CHECK (("btrim"("name") <> ''::"text"))
);

ALTER TABLE "public"."departments" OWNER TO "postgres";

COMMENT ON TABLE "public"."departments" IS '部署の階層。承認者は所属部署から親へたどった部署長（docs/specs/organization-chart.md §3）';

COMMENT ON COLUMN "public"."departments"."head_worker_id" IS '部署長。空席は NULL';

COMMENT ON COLUMN "public"."departments"."head_title" IS '部署長の役職名（表示用。承認の判定には使わない）';

COMMENT ON COLUMN "public"."departments"."is_active" IS '廃止した部署は false（履歴のため消さない）';

ALTER TABLE "public"."departments" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."departments_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."estimate_items" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "estimate_id" bigint NOT NULL,
    "parent_id" bigint,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "item_type" "text" NOT NULL,
    "category_symbol" "text",
    "name" "text" NOT NULL,
    "spec" "text",
    "quantity" numeric,
    "unit" "text",
    "unit_price" numeric,
    "amount" numeric,
    "note" "text",
    "sheet_id" "uuid",
    "linked_sheet_id" "uuid",
    "linked_category_item_id" bigint,
    CONSTRAINT "estimate_items_item_type_check" CHECK (("item_type" = ANY (ARRAY['category'::"text", 'item'::"text", 'subtotal'::"text", 'fixed'::"text"])))
);

ALTER TABLE "public"."estimate_items" OWNER TO "postgres";

ALTER TABLE "public"."estimate_items" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."estimate_items_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."estimate_sheets" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "estimate_id" bigint NOT NULL,
    "sort_order" integer DEFAULT 1 NOT NULL,
    "title" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."estimate_sheets" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."estimates" (
    "id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "deleted_at" timestamp with time zone,
    "estimate_number" "text" NOT NULL,
    "customer_id" bigint NOT NULL,
    "project_id" bigint,
    "created_by" bigint,
    "title" "text" NOT NULL,
    "site_location" "text",
    "work_period" "text",
    "issue_date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "valid_until" "date",
    "payment_terms" "text" DEFAULT '従来通り'::"text" NOT NULL,
    "notes" "text",
    "status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "tax_rate" numeric DEFAULT 0.10 NOT NULL,
    "show_fixed_fees" boolean DEFAULT true NOT NULL,
    "show_net" boolean DEFAULT false NOT NULL,
    "show_subtotals" boolean DEFAULT false NOT NULL,
    "stamp_header" "text" DEFAULT 'company'::"text" NOT NULL,
    "show_approver" boolean DEFAULT true NOT NULL,
    "total_with_tax" numeric,
    "net_calc_type" "text" DEFAULT 'auto'::"text",
    "net_perc" numeric DEFAULT 95,
    "net_amount" numeric,
    "customer_honorific" "text" DEFAULT '御中'::"text",
    "staff_id" integer,
    "approved_by" "text",
    "approved_at" timestamp with time zone,
    "returned_reason" "text",
    "lost_reason" "text",
    "approver_staff_id" integer,
    "show_reform_logo" boolean DEFAULT false NOT NULL,
    "fixed_fee_config" "jsonb",
    CONSTRAINT "estimates_stamp_header_check" CHECK (("stamp_header" = ANY (ARRAY['company'::"text", 'representative'::"text", 'none'::"text"]))),
    CONSTRAINT "estimates_status_check" CHECK (("status" = ANY (ARRAY['draft'::"text", 'pending'::"text", 'approved'::"text", 'returned'::"text", 'submitted'::"text", 'ordered'::"text", 'lost'::"text"])))
);

ALTER TABLE "public"."estimates" OWNER TO "postgres";

COMMENT ON COLUMN "public"."estimates"."net_calc_type" IS 'NET金額の計算タイプ (auto, perc, manual)';

COMMENT ON COLUMN "public"."estimates"."net_perc" IS 'NET金額の計算倍率 (%)';

COMMENT ON COLUMN "public"."estimates"."net_amount" IS 'NET金額の手入力値';

ALTER TABLE "public"."estimates" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."estimates_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."lineworks_dispatch_token" (
    "id" integer DEFAULT 1 NOT NULL,
    "token" "text" DEFAULT ("replace"(("gen_random_uuid"())::"text", '-'::"text", ''::"text") || "replace"(("gen_random_uuid"())::"text", '-'::"text", ''::"text")) NOT NULL,
    CONSTRAINT "lineworks_dispatch_token_id_check" CHECK (("id" = 1))
);

ALTER TABLE "public"."lineworks_dispatch_token" OWNER TO "postgres";

ALTER TABLE "public"."notification_outbox" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."notification_outbox_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE SEQUENCE IF NOT EXISTS "public"."office_staff_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE "public"."office_staff_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."office_staff_id_seq" OWNED BY "public"."office_staff"."id";

CREATE TABLE IF NOT EXISTS "public"."organization_change_logs" (
    "id" bigint NOT NULL,
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "changed_by" "uuid",
    "target_type" "text" NOT NULL,
    "target_id" bigint NOT NULL,
    "action" "text" NOT NULL,
    "before" "jsonb",
    "after" "jsonb",
    CONSTRAINT "organization_change_logs_action_check" CHECK (("action" = ANY (ARRAY['insert'::"text", 'update'::"text", 'delete'::"text"]))),
    CONSTRAINT "organization_change_logs_target_type_check" CHECK (("target_type" = ANY (ARRAY['department'::"text", 'worker'::"text"])))
);

ALTER TABLE "public"."organization_change_logs" OWNER TO "postgres";

COMMENT ON TABLE "public"."organization_change_logs" IS '部署（departments）と所属（Workers.department_id）の変更の履歴。トリガーだけが書く';

ALTER TABLE "public"."organization_change_logs" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."organization_change_logs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paid_leave_adjustments" (
    "id" bigint NOT NULL,
    "grant_id" bigint NOT NULL,
    "delta_days" numeric(4,1) NOT NULL,
    "reason" "text" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "paid_leave_adjustments_delta_days_check" CHECK (("delta_days" <> (0)::numeric)),
    CONSTRAINT "paid_leave_adjustments_reason_check" CHECK (("btrim"("reason") <> ''::"text"))
);

ALTER TABLE "public"."paid_leave_adjustments" OWNER TO "postgres";

COMMENT ON TABLE "public"."paid_leave_adjustments" IS '有給の手での修正（付与日数は書き換えず、増減を記録で足す。§3.5）';

ALTER TABLE "public"."paid_leave_adjustments" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."paid_leave_adjustments_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paid_leave_events" (
    "id" bigint NOT NULL,
    "request_id" bigint NOT NULL,
    "kind" "text" NOT NULL,
    "occurred_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "decided_by_worker_id" bigint,
    CONSTRAINT "paid_leave_events_kind_check" CHECK (("kind" = ANY (ARRAY['requested'::"text", 'approved'::"text", 'rejected'::"text", 'withdrawn'::"text", 'cancelled'::"text"])))
);

ALTER TABLE "public"."paid_leave_events" OWNER TO "postgres";

COMMENT ON TABLE "public"."paid_leave_events" IS '有給の申請の出来事（トップ画面の「お知らせ」。paid-leave.md §15）。申請の状態が変わるたびにトリガーが 1 行書き足す';

COMMENT ON COLUMN "public"."paid_leave_events"."occurred_at" IS '取引の時刻（now()）。まとめて入れた・まとめて決めた申請は同じ時刻になり、画面で 1 件にまとめる';

COMMENT ON COLUMN "public"."paid_leave_events"."decided_by_worker_id" IS '許可・却下した社員（その段の承認者本人が決めたときだけ）。事務が代わりに決めたときは NULL（画面は「事務所」）';

ALTER TABLE "public"."paid_leave_events" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."paid_leave_events_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paid_leave_grants" (
    "id" bigint NOT NULL,
    "worker_id" bigint NOT NULL,
    "grant_date" "date" NOT NULL,
    "expires_on" "date" NOT NULL,
    "days" numeric(4,1) NOT NULL,
    "source" "text" NOT NULL,
    "status" "text" NOT NULL,
    "basis" "jsonb",
    "pre_system_taken_days" numeric(4,1) DEFAULT 0 NOT NULL,
    "note" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "paid_leave_grants_check" CHECK (("expires_on" >= "grant_date")),
    CONSTRAINT "paid_leave_grants_check1" CHECK ((("source" = 'migration'::"text") OR ("pre_system_taken_days" = (0)::numeric))),
    CONSTRAINT "paid_leave_grants_check2" CHECK ((("status" = 'confirmed'::"text") OR (NULLIF("btrim"("note"), ''::"text") IS NOT NULL))),
    CONSTRAINT "paid_leave_grants_days_check" CHECK (("days" >= (0)::numeric)),
    CONSTRAINT "paid_leave_grants_pre_system_taken_days_check" CHECK (("pre_system_taken_days" >= (0)::numeric)),
    CONSTRAINT "paid_leave_grants_source_check" CHECK (("source" = ANY (ARRAY['auto'::"text", 'manual'::"text", 'migration'::"text"]))),
    CONSTRAINT "paid_leave_grants_status_check" CHECK (("status" = ANY (ARRAY['confirmed'::"text", 'excluded'::"text"])))
);

ALTER TABLE "public"."paid_leave_grants" OWNER TO "postgres";

COMMENT ON TABLE "public"."paid_leave_grants" IS '有給の付与。記録は消さない（docs/specs/paid-leave.md §3.1）。書き込みは RPC だけ';

COMMENT ON COLUMN "public"."paid_leave_grants"."days" IS '付与日数。移行（source=migration）は移行時点の残日数';

COMMENT ON COLUMN "public"."paid_leave_grants"."status" IS 'confirmed: 確定 / excluded: 付与の案を外した（出勤率 8 割など。note に理由）';

COMMENT ON COLUMN "public"."paid_leave_grants"."pre_system_taken_days" IS '使い始める前に、この付与の期間に取った日数（年 5 日の判定用。移行だけ）';

ALTER TABLE "public"."paid_leave_grants" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."paid_leave_grants_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paid_leave_request_steps" (
    "request_id" bigint NOT NULL,
    "step" integer NOT NULL,
    "approver_worker_id" bigint,
    "decision" "text",
    "decided_by_worker_id" bigint,
    "decided_by" "uuid",
    "decided_at" timestamp with time zone,
    "comment" "text",
    CONSTRAINT "paid_leave_request_steps_decision_check" CHECK (("decision" = ANY (ARRAY['approved'::"text", 'rejected'::"text"]))),
    CONSTRAINT "paid_leave_request_steps_step_check" CHECK (("step" >= 1))
);

ALTER TABLE "public"."paid_leave_request_steps" OWNER TO "postgres";

COMMENT ON TABLE "public"."paid_leave_request_steps" IS '承認の流れ（申請したときに resolve_approval_chain() から最大 2 段を保存。承認者なしは step 1 に NULL）';

CREATE TABLE IF NOT EXISTS "public"."paid_leave_requests" (
    "id" bigint NOT NULL,
    "worker_id" bigint NOT NULL,
    "leave_date" "date" NOT NULL,
    "part" "text" NOT NULL,
    "days" numeric(2,1) NOT NULL,
    "source" "text" NOT NULL,
    "status" "text" NOT NULL,
    "current_step" integer,
    "assignment_id" bigint,
    "insufficient_balance" boolean DEFAULT false NOT NULL,
    "reason" "text",
    "cancel_reason" "text",
    "requested_by" "uuid",
    "cancelled_by" "uuid",
    "ended_by_removal" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "decided_at" timestamp with time zone,
    "requested_by_name" "text",
    "group_id" "uuid",
    CONSTRAINT "paid_leave_requests_check" CHECK ((("part" = 'full'::"text") = ("days" = 1.0))),
    CONSTRAINT "paid_leave_requests_check1" CHECK ((("status" = 'pending'::"text") = ("current_step" IS NOT NULL))),
    CONSTRAINT "paid_leave_requests_days_check" CHECK (("days" = ANY (ARRAY[0.5, 1.0]))),
    CONSTRAINT "paid_leave_requests_part_check" CHECK (("part" = ANY (ARRAY['full'::"text", 'am'::"text", 'pm'::"text"]))),
    CONSTRAINT "paid_leave_requests_source_check" CHECK (("source" = ANY (ARRAY['advance'::"text", 'daily_report'::"text", 'admin'::"text"]))),
    CONSTRAINT "paid_leave_requests_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'rejected'::"text", 'withdrawn'::"text", 'cancelled'::"text"])))
);

ALTER TABLE "public"."paid_leave_requests" OWNER TO "postgres";

COMMENT ON TABLE "public"."paid_leave_requests" IS '有給の申請（docs/specs/paid-leave.md §3.2）。記録は消さない。書き込みは RPC と配置表の同期トリガーだけ';

COMMENT ON COLUMN "public"."paid_leave_requests"."source" IS 'advance: 事前の申請 / daily_report: 本人が日報から / admin: 事務・管理者が配置表から本人の代わりに（P3）';

COMMENT ON COLUMN "public"."paid_leave_requests"."insufficient_balance" IS '申請したときに使える残りが足りなかった（日報・配置表からの申請だけ。止めずに承認者へ知らせる）';

COMMENT ON COLUMN "public"."paid_leave_requests"."requested_by_name" IS '申請を入れた人の名前（担当者名、なければ作業員名）。入れたときの名前を残す';

COMMENT ON COLUMN "public"."paid_leave_requests"."group_id" IS '期間でまとめて入れた有給のまとめ番号（§12）。1 日ずつ入れた申請は NULL';

ALTER TABLE "public"."paid_leave_requests" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."paid_leave_requests_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paid_leave_usages" (
    "request_id" bigint NOT NULL,
    "grant_id" bigint NOT NULL,
    "days" numeric(3,1) NOT NULL,
    CONSTRAINT "paid_leave_usages_days_check" CHECK (("days" > (0)::numeric))
);

ALTER TABLE "public"."paid_leave_usages" OWNER TO "postgres";

COMMENT ON TABLE "public"."paid_leave_usages" IS '承認した申請をどの付与分から引いたか（古い付与分から。§3.4）';

CREATE TABLE IF NOT EXISTS "public"."paint_abbreviations" (
    "id" bigint NOT NULL,
    "code" "text" NOT NULL,
    "name" "text",
    "description" "text",
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_abbreviations" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_abbreviations" IS '塗装仕様の略号マスタ（公共建築工事標準仕様書等）';

ALTER TABLE "public"."paint_abbreviations" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_abbreviations_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paint_classification_axes" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_classification_axes" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_classification_axes" IS '塗料分類軸マスタ（系統/樹脂/水性溶剤区分/液性/JIS認証等の「軸」）';

ALTER TABLE "public"."paint_classification_axes" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_classification_axes_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paint_classification_tags" (
    "id" bigint NOT NULL,
    "axis_id" bigint NOT NULL,
    "value" "text" NOT NULL,
    "sort_order" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_classification_tags" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_classification_tags" IS '塗料分類タグ値マスタ（軸ごとの具体的な値）';

ALTER TABLE "public"."paint_classification_tags" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_classification_tags_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paint_manufacturers" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_manufacturers" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_manufacturers" IS '塗料メーカーマスタ';

ALTER TABLE "public"."paint_manufacturers" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_manufacturers_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paint_process_roles" (
    "id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "sort_order" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_process_roles" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_process_roles" IS '工程区分マスタ（下塗/中塗/上塗等）';

ALTER TABLE "public"."paint_process_roles" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_process_roles_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paint_product_standards" (
    "product_id" bigint NOT NULL,
    "standard_id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_product_standards" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_product_standards" IS '製品と規格認証の対応（多対多）';

CREATE TABLE IF NOT EXISTS "public"."paint_product_tags" (
    "product_id" bigint NOT NULL,
    "tag_id" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."paint_product_tags" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_product_tags" IS '塗料製品と分類タグの多対多紐付け';

CREATE TABLE IF NOT EXISTS "public"."paint_products" (
    "id" bigint NOT NULL,
    "manufacturer_id" bigint NOT NULL,
    "process_role_id" bigint NOT NULL,
    "name" "text" NOT NULL,
    "product_code" "text",
    "standard_usage_rate" numeric,
    "usage_rate_unit" "text",
    "recoat_interval_standard_days" integer,
    "recoat_interval_max_days" integer,
    "dilution_rate" "text",
    "pot_life" "text",
    "drying_time" "text",
    "reference_price" numeric,
    "reference_price_unit" "text",
    "deleted_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "formaldehyde_grade" "text"
);

ALTER TABLE "public"."paint_products" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_products" IS '塗料製品マスタ';

COMMENT ON COLUMN "public"."paint_products"."standard_usage_rate" IS '標準使用量（メーカー公表値）';

COMMENT ON COLUMN "public"."paint_products"."recoat_interval_standard_days" IS '上塗間隔 標準値（日換算）';

COMMENT ON COLUMN "public"."paint_products"."recoat_interval_max_days" IS '上塗間隔 許容上限（日換算）';

COMMENT ON COLUMN "public"."paint_products"."dilution_rate" IS '希釈率（自由記述、例: 5〜10%(23℃)）';

COMMENT ON COLUMN "public"."paint_products"."reference_price" IS '未購入品の参考単価（実仕入がある場合はPurchaseRecordsを優先参照）';

COMMENT ON COLUMN "public"."paint_products"."formaldehyde_grade" IS 'ホルムアルデヒド放散等級（例: F☆☆☆☆）';

ALTER TABLE "public"."paint_products" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_products_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."paint_standards" (
    "id" bigint NOT NULL,
    "standard_type" "text" NOT NULL,
    "code" "text" NOT NULL,
    "name" "text",
    "is_abolished" boolean DEFAULT false NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "paint_standards_standard_type_check" CHECK (("standard_type" = ANY (ARRAY['JIS'::"text", 'JASS'::"text"])))
);

ALTER TABLE "public"."paint_standards" OWNER TO "postgres";

COMMENT ON TABLE "public"."paint_standards" IS 'JIS / JASS 規格マスタ（規格番号つき）';

ALTER TABLE "public"."paint_standards" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."paint_standards_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."password_change_log_reads" (
    "auth_user_id" "uuid" NOT NULL,
    "last_read_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."password_change_log_reads" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."password_change_log_state" (
    "auth_user_id" "uuid" NOT NULL,
    "password_fingerprint" "text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."password_change_log_state" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."password_change_logs" (
    "id" bigint NOT NULL,
    "auth_user_id" "uuid",
    "staff_id" bigint,
    "staff_name" "text",
    "email" "text",
    "kind" "text" DEFAULT 'recovery'::"text" NOT NULL,
    "user_agent" "text",
    "ip_address" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "operator_staff_id" bigint,
    "operator_staff_name" "text",
    "login_id" "text",
    "forwarded_for" "text",
    "worker_id" bigint,
    CONSTRAINT "password_change_logs_kind_check" CHECK (("kind" = ANY (ARRAY['recovery'::"text", 'self'::"text", 'admin_reset'::"text"])))
);

ALTER TABLE "public"."password_change_logs" OWNER TO "postgres";

CREATE SEQUENCE IF NOT EXISTS "public"."password_change_logs_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE "public"."password_change_logs_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."password_change_logs_id_seq" OWNED BY "public"."password_change_logs"."id";

CREATE OR REPLACE VIEW "public"."project_tasks_directory" AS
 SELECT "id",
    "created_at",
    "projectId",
    "name",
    "order",
    "status",
    "target_hours",
    "progress_percentage",
    "startDate",
    "endDate"
   FROM "public"."ProjectTasks"
  WHERE (("public"."current_staff_role"() = 'worker'::"text") OR "public"."is_office_or_admin"());

ALTER VIEW "public"."project_tasks_directory" OWNER TO "postgres";

COMMENT ON VIEW "public"."project_tasks_directory" IS '工種（作業項目）の一覧。見積金額（estimated_amount）を含まない。作業員画面はこちらを読む';

CREATE OR REPLACE VIEW "public"."projects_directory" AS
 SELECT "id",
    "created_at",
    "name",
    "short_name",
    "status",
    "startDate",
    "endDate",
    "foreman_worker_id",
    "bar_color",
    "display_order",
    "order",
    "show_on_home",
    "assignment_target_ninku",
    "travel_minutes",
    "work_start_allowed_time",
    "site_manager_1_worker_id",
    "site_manager_2_worker_id",
    "site_manager_3_worker_id",
    "site_manager_4_worker_id",
    "actual_departure_time"
   FROM "public"."Projects"
  WHERE ("public"."is_staff"() OR "public"."is_personal_worker"());

ALTER VIEW "public"."projects_directory" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."schedule_share" (
    "id" integer DEFAULT 1 NOT NULL,
    "token" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "schedule_share_id_check" CHECK (("id" = 1))
);

ALTER TABLE "public"."schedule_share" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."subcontractor_records_directory" AS
 SELECT "id",
    "project_id",
    "date",
    "company_name",
    "worker_count",
    "worker_name",
    "subcontractor_id"
   FROM "public"."SubcontractorRecords"
  WHERE (("public"."current_staff_role"() = 'worker'::"text") OR "public"."is_office_or_admin"());

ALTER VIEW "public"."subcontractor_records_directory" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."subcontractors_directory" AS
 SELECT "id",
    "name",
    "active"
   FROM "public"."Subcontractors"
  WHERE (("public"."current_staff_role"() = 'worker'::"text") OR "public"."is_office_or_admin"());

ALTER VIEW "public"."subcontractors_directory" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."system_settings" (
    "id" integer DEFAULT 1 NOT NULL,
    "hourly_wage" integer DEFAULT 3500 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "timezone"('utc'::"text", "now"()) NOT NULL,
    "company_name" "text",
    "company_zip" "text",
    "company_address" "text",
    "company_tel" "text",
    "company_fax" "text",
    "stamp_company_url" "text",
    "stamp_representative_url" "text",
    "stamp_approver_url" "text",
    "est_default_show_fixed_fees" boolean DEFAULT true NOT NULL,
    "est_default_show_net" boolean DEFAULT true NOT NULL,
    "est_default_show_subtotals" boolean DEFAULT false NOT NULL,
    "est_default_stamp_header" "text" DEFAULT 'company'::"text" NOT NULL,
    "est_default_show_approver" boolean DEFAULT false NOT NULL,
    "est_default_valid_days" integer DEFAULT 30 NOT NULL,
    "lineworks_enabled" boolean DEFAULT false NOT NULL,
    "early_rule_start_date" "date",
    "lineworks_notify_approval_pending" boolean DEFAULT true NOT NULL,
    "lineworks_notify_approval_result" boolean DEFAULT true NOT NULL,
    "lineworks_notify_estimate_request" boolean DEFAULT true NOT NULL,
    "lineworks_notify_estimate_result" boolean DEFAULT true NOT NULL,
    "lineworks_worker_app_url" "text",
    "lineworks_admin_app_url" "text",
    "lineworks_notify_cert_expiry" boolean DEFAULT true NOT NULL,
    "paid_leave_obligation_alert_months" integer DEFAULT 3 NOT NULL,
    "paid_leave_requests_start_on" "date",
    "est_fixed_fee_defaults" "jsonb",
    CONSTRAINT "ensure_single_row" CHECK (("id" = 1)),
    CONSTRAINT "system_settings_paid_leave_obligation_alert_months_check" CHECK ((("paid_leave_obligation_alert_months" >= 1) AND ("paid_leave_obligation_alert_months" <= 12)))
);

ALTER TABLE "public"."system_settings" OWNER TO "postgres";

COMMENT ON COLUMN "public"."system_settings"."lineworks_enabled" IS 'LINE WORKS Bot通知の有効/無効。認証情報は Edge Functions の Secrets で管理する。';

COMMENT ON COLUMN "public"."system_settings"."early_rule_start_date" IS '早出の新しいルールの適用開始日。NULL の間は 08:00 より前の分をすべて承認不要の早出とする';

COMMENT ON COLUMN "public"."system_settings"."paid_leave_obligation_alert_months" IS '年 5 日の取得義務: 期限まで何か月を切って 5 日に届かない人をホームに出すか（§3.12）';

COMMENT ON COLUMN "public"."system_settings"."paid_leave_requests_start_on" IS '有給の申請を始めた日（このマイグレーションを流した日）。これより前の日の配置表の有給は申請にしない';

CREATE OR REPLACE VIEW "public"."v_estimate_category_totals" WITH ("security_invoker"='true') AS
 SELECT "e"."id" AS "estimate_id",
    "e"."estimate_number",
    "e"."title" AS "estimate_title",
    "i"."id" AS "category_item_id",
    "i"."category_symbol",
    "i"."name" AS "category_name",
    "sum"(
        CASE
            WHEN ("c"."item_type" = 'item'::"text") THEN COALESCE("c"."amount", (0)::numeric)
            ELSE (0)::numeric
        END) AS "category_amount"
   FROM (("public"."estimates" "e"
     JOIN "public"."estimate_items" "i" ON ((("i"."estimate_id" = "e"."id") AND ("i"."item_type" = 'category'::"text"))))
     LEFT JOIN "public"."estimate_items" "c" ON ((("c"."parent_id" = "i"."id") AND ("c"."item_type" = 'item'::"text"))))
  WHERE ("e"."deleted_at" IS NULL)
  GROUP BY "e"."id", "e"."estimate_number", "e"."title", "i"."id", "i"."category_symbol", "i"."name";

ALTER VIEW "public"."v_estimate_category_totals" OWNER TO "postgres";

CREATE OR REPLACE VIEW "public"."workers_directory" AS
 SELECT "id",
    "name",
    "display_order",
    "worker_type",
    "resignation_date",
    "show_in_assignment",
    "subcontractor_id"
   FROM "public"."Workers"
  WHERE ("public"."is_staff"() OR "public"."is_personal_worker"());

ALTER VIEW "public"."workers_directory" OWNER TO "postgres";

ALTER TABLE ONLY "public"."ProjectSuspensions" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."ProjectSuspensions_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."office_staff" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."office_staff_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."password_change_logs" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."password_change_logs_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."AssignmentCellComments"
    ADD CONSTRAINT "AssignmentCellComments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."Assignments"
    ADD CONSTRAINT "Assignments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."CertificationNames"
    ADD CONSTRAINT "CertificationNames_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."CertificationNames"
    ADD CONSTRAINT "CertificationNames_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."CompanyHolidays"
    ADD CONSTRAINT "CompanyHolidays_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."Customers"
    ADD CONSTRAINT "Customers_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."InventoryItems"
    ADD CONSTRAINT "InventoryItems_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."OvertimeApprovals"
    ADD CONSTRAINT "OvertimeApprovals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."OvertimeApprovals"
    ADD CONSTRAINT "OvertimeApprovals_project_id_worker_name_date_key" UNIQUE ("project_id", "worker_name", "date");

ALTER TABLE ONLY "public"."ProjectSuspensions"
    ADD CONSTRAINT "ProjectSuspensions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ProjectTasks"
    ADD CONSTRAINT "ProjectTasks_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_display_order_key" UNIQUE ("display_order");

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_order_key" UNIQUE ("order");

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."PurchaseRecords"
    ADD CONSTRAINT "PurchaseRecords_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."SubcontractContracts"
    ADD CONSTRAINT "SubcontractContracts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."SubcontractorRecords"
    ADD CONSTRAINT "SubcontractorRecords_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."Subcontractors"
    ADD CONSTRAINT "Subcontractors_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."SupplierLedgerEntries"
    ADD CONSTRAINT "SupplierLedgerEntries_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."TaskRecords"
    ADD CONSTRAINT "TaskRecords_id_key" UNIQUE ("id");

ALTER TABLE ONLY "public"."TaskRecords"
    ADD CONSTRAINT "TaskRecords_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."Warehouses"
    ADD CONSTRAINT "Warehouses_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."Warehouses"
    ADD CONSTRAINT "Warehouses_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."WorkAllowanceApprovals"
    ADD CONSTRAINT "WorkAllowanceApprovals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."WorkAllowanceApprovals"
    ADD CONSTRAINT "WorkAllowanceApprovals_project_id_worker_name_date_key" UNIQUE ("project_id", "worker_name", "date");

ALTER TABLE ONLY "public"."WorkerCertifications"
    ADD CONSTRAINT "WorkerCertifications_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."WorkerDailyBreakSettings"
    ADD CONSTRAINT "WorkerDailyBreakSettings_pkey" PRIMARY KEY ("worker_name", "date");

ALTER TABLE ONLY "public"."WorkerDailyDepartures"
    ADD CONSTRAINT "WorkerDailyDepartures_pkey" PRIMARY KEY ("worker_name", "date");

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "Workers_display_order_key" UNIQUE ("display_order");

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "Workers_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."AssignmentCellComments"
    ADD CONSTRAINT "assignment_cell_comments_project_date_key" UNIQUE ("project_id", "date");

ALTER TABLE ONLY "public"."coating_system_abbreviations"
    ADD CONSTRAINT "coating_system_abbreviations_pkey" PRIMARY KEY ("coating_system_id", "abbreviation_id");

ALTER TABLE ONLY "public"."coating_system_steps"
    ADD CONSTRAINT "coating_system_steps_coating_system_id_step_order_key" UNIQUE ("coating_system_id", "step_order");

ALTER TABLE ONLY "public"."coating_system_steps"
    ADD CONSTRAINT "coating_system_steps_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."coating_system_variants"
    ADD CONSTRAINT "coating_system_variants_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."coating_systems"
    ADD CONSTRAINT "coating_systems_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cost_settings"
    ADD CONSTRAINT "cost_settings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."departments"
    ADD CONSTRAINT "departments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."estimate_items"
    ADD CONSTRAINT "estimate_items_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."estimate_sheets"
    ADD CONSTRAINT "estimate_sheets_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_estimate_number_key" UNIQUE ("estimate_number");

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."lineworks_dispatch_token"
    ADD CONSTRAINT "lineworks_dispatch_token_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."notification_outbox"
    ADD CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."office_staff"
    ADD CONSTRAINT "office_staff_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."organization_change_logs"
    ADD CONSTRAINT "organization_change_logs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paid_leave_adjustments"
    ADD CONSTRAINT "paid_leave_adjustments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paid_leave_events"
    ADD CONSTRAINT "paid_leave_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paid_leave_grants"
    ADD CONSTRAINT "paid_leave_grants_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paid_leave_grants"
    ADD CONSTRAINT "paid_leave_grants_worker_id_grant_date_key" UNIQUE ("worker_id", "grant_date");

ALTER TABLE ONLY "public"."paid_leave_request_steps"
    ADD CONSTRAINT "paid_leave_request_steps_pkey" PRIMARY KEY ("request_id", "step");

ALTER TABLE ONLY "public"."paid_leave_requests"
    ADD CONSTRAINT "paid_leave_requests_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paid_leave_usages"
    ADD CONSTRAINT "paid_leave_usages_pkey" PRIMARY KEY ("request_id", "grant_id");

ALTER TABLE ONLY "public"."paint_abbreviations"
    ADD CONSTRAINT "paint_abbreviations_code_key" UNIQUE ("code");

ALTER TABLE ONLY "public"."paint_abbreviations"
    ADD CONSTRAINT "paint_abbreviations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_classification_axes"
    ADD CONSTRAINT "paint_classification_axes_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."paint_classification_axes"
    ADD CONSTRAINT "paint_classification_axes_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_classification_tags"
    ADD CONSTRAINT "paint_classification_tags_axis_id_value_key" UNIQUE ("axis_id", "value");

ALTER TABLE ONLY "public"."paint_classification_tags"
    ADD CONSTRAINT "paint_classification_tags_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_manufacturers"
    ADD CONSTRAINT "paint_manufacturers_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."paint_manufacturers"
    ADD CONSTRAINT "paint_manufacturers_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_process_roles"
    ADD CONSTRAINT "paint_process_roles_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."paint_process_roles"
    ADD CONSTRAINT "paint_process_roles_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_product_standards"
    ADD CONSTRAINT "paint_product_standards_pkey" PRIMARY KEY ("product_id", "standard_id");

ALTER TABLE ONLY "public"."paint_product_tags"
    ADD CONSTRAINT "paint_product_tags_pkey" PRIMARY KEY ("product_id", "tag_id");

ALTER TABLE ONLY "public"."paint_products"
    ADD CONSTRAINT "paint_products_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_standards"
    ADD CONSTRAINT "paint_standards_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."paint_standards"
    ADD CONSTRAINT "paint_standards_standard_type_code_key" UNIQUE ("standard_type", "code");

ALTER TABLE ONLY "public"."password_change_log_reads"
    ADD CONSTRAINT "password_change_log_reads_pkey" PRIMARY KEY ("auth_user_id");

ALTER TABLE ONLY "public"."password_change_log_state"
    ADD CONSTRAINT "password_change_log_state_pkey" PRIMARY KEY ("auth_user_id");

ALTER TABLE ONLY "public"."password_change_logs"
    ADD CONSTRAINT "password_change_logs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."schedule_share"
    ADD CONSTRAINT "schedule_share_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."SubcontractContracts"
    ADD CONSTRAINT "subcontract_contracts_ukeoi_no_overlap" EXCLUDE USING "gist" ("project_id" WITH =, "subcontractor_id" WITH =, "daterange"("start_date", COALESCE("end_date", '9999-12-31'::"date"), '[]'::"text") WITH &&) WHERE (("type" = '請負'::"text"));

ALTER TABLE ONLY "public"."system_settings"
    ADD CONSTRAINT "system_settings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."WorkerCertifications"
    ADD CONSTRAINT "unique_worker_certification_name" UNIQUE ("workerId", "name");

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "workers_auth_user_id_key" UNIQUE ("auth_user_id");

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "workers_subcontractor_id_key" UNIQUE ("subcontractor_id");

CREATE INDEX "assignment_cell_comments_date_idx" ON "public"."AssignmentCellComments" USING "btree" ("date");

CREATE INDEX "assignments_project_date_idx" ON "public"."Assignments" USING "btree" ("projectId", "date");

CREATE INDEX "assignments_worker_date_idx" ON "public"."Assignments" USING "btree" ("workerId", "date");

CREATE INDEX "assignments_worker_substitute_idx" ON "public"."Assignments" USING "btree" ("workerId", "substitute_for_date") WHERE ("substitute_for_date" IS NOT NULL);

CREATE INDEX "coating_system_variants_system_idx" ON "public"."coating_system_variants" USING "btree" ("coating_system_id");

CREATE INDEX "coating_systems_primary_product_idx" ON "public"."coating_systems" USING "btree" ("primary_product_id");

CREATE INDEX "departments_parent_id_idx" ON "public"."departments" USING "btree" ("parent_id");

CREATE INDEX "estimate_items_sheet_id_idx" ON "public"."estimate_items" USING "btree" ("sheet_id");

CREATE INDEX "estimate_sheets_estimate_id_idx" ON "public"."estimate_sheets" USING "btree" ("estimate_id");

CREATE INDEX "idx_coating_system_steps_product_id" ON "public"."coating_system_steps" USING "btree" ("product_id");

CREATE INDEX "idx_estimate_items_estimate" ON "public"."estimate_items" USING "btree" ("estimate_id");

CREATE INDEX "idx_estimate_items_parent" ON "public"."estimate_items" USING "btree" ("parent_id");

CREATE INDEX "idx_estimate_items_sort" ON "public"."estimate_items" USING "btree" ("estimate_id", "sort_order");

CREATE INDEX "idx_estimates_customer_id" ON "public"."estimates" USING "btree" ("customer_id");

CREATE INDEX "idx_estimates_deleted_at" ON "public"."estimates" USING "btree" ("deleted_at");

CREATE INDEX "idx_estimates_project_id" ON "public"."estimates" USING "btree" ("project_id");

CREATE INDEX "idx_estimates_status" ON "public"."estimates" USING "btree" ("status");

CREATE INDEX "idx_inventory_items_category" ON "public"."InventoryItems" USING "btree" ("category");

CREATE INDEX "idx_inventory_items_name" ON "public"."InventoryItems" USING "btree" ("name");

CREATE INDEX "idx_inventory_items_warehouse" ON "public"."InventoryItems" USING "btree" ("warehouse_id");

CREATE INDEX "idx_notification_outbox_created_at" ON "public"."notification_outbox" USING "btree" ("created_at");

CREATE INDEX "idx_notification_outbox_status" ON "public"."notification_outbox" USING "btree" ("status", "id");

CREATE INDEX "idx_overtime_approvals_lookup" ON "public"."OvertimeApprovals" USING "btree" ("worker_name", "date");

CREATE INDEX "idx_overtime_approvals_project_status" ON "public"."OvertimeApprovals" USING "btree" ("project_id", "status");

CREATE INDEX "idx_overtime_approvals_unacknowledged" ON "public"."OvertimeApprovals" USING "btree" ("worker_name") WHERE (("status" = 'approved'::"text") AND ("acknowledged_at" IS NULL));

CREATE INDEX "idx_paint_classification_tags_axis_id" ON "public"."paint_classification_tags" USING "btree" ("axis_id");

CREATE INDEX "idx_paint_product_tags_tag_id" ON "public"."paint_product_tags" USING "btree" ("tag_id");

CREATE INDEX "idx_paint_products_manufacturer_id" ON "public"."paint_products" USING "btree" ("manufacturer_id");

CREATE INDEX "idx_paint_products_process_role_id" ON "public"."paint_products" USING "btree" ("process_role_id");

CREATE INDEX "idx_purchase_records_paint_product_id" ON "public"."PurchaseRecords" USING "btree" ("paint_product_id");

CREATE INDEX "idx_purchase_records_project_id" ON "public"."PurchaseRecords" USING "btree" ("project_id");

CREATE INDEX "idx_supplier_ledger_entry_date" ON "public"."SupplierLedgerEntries" USING "btree" ("entry_date");

CREATE INDEX "idx_supplier_ledger_project_code" ON "public"."SupplierLedgerEntries" USING "btree" ("project_code");

CREATE INDEX "idx_supplier_ledger_project_id" ON "public"."SupplierLedgerEntries" USING "btree" ("project_id");

CREATE INDEX "idx_supplier_ledger_supplier_date" ON "public"."SupplierLedgerEntries" USING "btree" ("supplier_name", "entry_date", "sort_order", "id");

CREATE INDEX "idx_work_allowance_approvals_lookup" ON "public"."WorkAllowanceApprovals" USING "btree" ("worker_name", "date");

CREATE INDEX "idx_work_allowance_approvals_project_status" ON "public"."WorkAllowanceApprovals" USING "btree" ("project_id", "status");

CREATE INDEX "idx_work_allowance_approvals_unacknowledged" ON "public"."WorkAllowanceApprovals" USING "btree" ("worker_name") WHERE (("status" = 'approved'::"text") AND ("acknowledged_at" IS NULL));

CREATE UNIQUE INDEX "office_staff_auth_user_id_key" ON "public"."office_staff" USING "btree" ("auth_user_id") WHERE ("auth_user_id" IS NOT NULL);

CREATE UNIQUE INDEX "office_staff_worker_id_key" ON "public"."office_staff" USING "btree" ("worker_id") WHERE ("worker_id" IS NOT NULL);

CREATE INDEX "organization_change_logs_target_idx" ON "public"."organization_change_logs" USING "btree" ("target_type", "target_id", "changed_at" DESC);

CREATE INDEX "paid_leave_adjustments_grant_idx" ON "public"."paid_leave_adjustments" USING "btree" ("grant_id");

CREATE INDEX "paid_leave_events_occurred_idx" ON "public"."paid_leave_events" USING "btree" ("occurred_at" DESC);

CREATE INDEX "paid_leave_events_request_idx" ON "public"."paid_leave_events" USING "btree" ("request_id");

CREATE INDEX "paid_leave_grants_worker_idx" ON "public"."paid_leave_grants" USING "btree" ("worker_id", "grant_date");

CREATE INDEX "paid_leave_request_steps_approver_idx" ON "public"."paid_leave_request_steps" USING "btree" ("approver_worker_id");

CREATE UNIQUE INDEX "paid_leave_requests_active_key" ON "public"."paid_leave_requests" USING "btree" ("worker_id", "leave_date", "part") WHERE ("status" = ANY (ARRAY['pending'::"text", 'approved'::"text"]));

CREATE INDEX "paid_leave_requests_assignment_idx" ON "public"."paid_leave_requests" USING "btree" ("assignment_id") WHERE ("assignment_id" IS NOT NULL);

CREATE INDEX "paid_leave_requests_group_idx" ON "public"."paid_leave_requests" USING "btree" ("group_id") WHERE ("group_id" IS NOT NULL);

CREATE INDEX "paid_leave_requests_pending_idx" ON "public"."paid_leave_requests" USING "btree" ("status") WHERE ("status" = 'pending'::"text");

CREATE INDEX "paid_leave_requests_worker_idx" ON "public"."paid_leave_requests" USING "btree" ("worker_id", "leave_date");

CREATE INDEX "paid_leave_usages_grant_idx" ON "public"."paid_leave_usages" USING "btree" ("grant_id");

CREATE INDEX "password_change_logs_created_at_idx" ON "public"."password_change_logs" USING "btree" ("created_at" DESC);

CREATE UNIQUE INDEX "projects_project_code_key" ON "public"."Projects" USING "btree" ("project_code") WHERE (("project_code" IS NOT NULL) AND ("project_code" <> ''::"text"));

CREATE UNIQUE INDEX "subcontract_contracts_joyo_key" ON "public"."SubcontractContracts" USING "btree" ("project_id", "subcontractor_id") WHERE ("type" = '常用'::"text");

CREATE INDEX "subcontract_contracts_project_idx" ON "public"."SubcontractContracts" USING "btree" ("project_id");

CREATE INDEX "subcontractor_records_project_sub_idx" ON "public"."SubcontractorRecords" USING "btree" ("project_id", "subcontractor_id", "date");

CREATE UNIQUE INDEX "subcontractors_normalized_name_key" ON "public"."Subcontractors" USING "btree" ("public"."normalize_company_name"("name"));

CREATE UNIQUE INDEX "task_records_worker_slot_key" ON "public"."TaskRecords" USING "btree" ("worker_name", "date", "project_task_id", "start_time") WHERE ("start_time" IS NOT NULL);

CREATE INDEX "worker_daily_departures_project_date_idx" ON "public"."WorkerDailyDepartures" USING "btree" ("project_id", "date");

CREATE INDEX "workers_department_id_idx" ON "public"."Workers" USING "btree" ("department_id") WHERE ("department_id" IS NOT NULL);

CREATE OR REPLACE TRIGGER "projects_link_supplier_ledger" AFTER INSERT OR UPDATE OF "project_code" ON "public"."Projects" FOR EACH ROW EXECUTE FUNCTION "public"."_projects_link_supplier_ledger"();

CREATE OR REPLACE TRIGGER "supplier_ledger_link_project" BEFORE INSERT OR UPDATE OF "project_code", "project_id" ON "public"."SupplierLedgerEntries" FOR EACH ROW EXECUTE FUNCTION "public"."_supplier_ledger_link_project"();

CREATE OR REPLACE TRIGGER "supplier_ledger_touch_updated_at" BEFORE UPDATE ON "public"."SupplierLedgerEntries" FOR EACH ROW EXECUTE FUNCTION "public"."_touch_updated_at"();

CREATE OR REPLACE TRIGGER "system_settings_copy_hourly_wage" AFTER UPDATE OF "hourly_wage" ON "public"."system_settings" FOR EACH ROW WHEN ((("new"."id" = 1) AND ("new"."hourly_wage" IS DISTINCT FROM "old"."hourly_wage"))) EXECUTE FUNCTION "public"."_copy_hourly_wage_to_cost_settings"();

CREATE OR REPLACE TRIGGER "task_records_refresh_departure" AFTER INSERT OR DELETE OR UPDATE OF "start_time", "date", "worker_name", "project_id" ON "public"."TaskRecords" FOR EACH ROW EXECUTE FUNCTION "public"."_task_records_refresh_departure"();

CREATE OR REPLACE TRIGGER "task_records_set_early_overtime" BEFORE INSERT OR UPDATE OF "start_time", "end_time", "overtime_hours", "early_overtime_hours", "early_unapproved_hours", "date", "project_id" ON "public"."TaskRecords" FOR EACH ROW EXECUTE FUNCTION "public"."_task_records_set_early_overtime"();

CREATE OR REPLACE TRIGGER "task_records_touch_updated_at" BEFORE UPDATE ON "public"."TaskRecords" FOR EACH ROW EXECUTE FUNCTION "public"."_touch_updated_at"();

CREATE OR REPLACE TRIGGER "trg_calc_estimate_item_amount" BEFORE INSERT OR UPDATE OF "quantity", "unit_price" ON "public"."estimate_items" FOR EACH ROW EXECUTE FUNCTION "public"."calc_estimate_item_amount"();

CREATE OR REPLACE TRIGGER "trg_check_department_integrity" BEFORE INSERT OR UPDATE ON "public"."departments" FOR EACH ROW EXECUTE FUNCTION "public"."check_department_integrity"();

CREATE OR REPLACE TRIGGER "trg_check_worker_department" BEFORE INSERT OR UPDATE OF "department_id" ON "public"."Workers" FOR EACH ROW EXECUTE FUNCTION "public"."check_worker_department"();

CREATE OR REPLACE TRIGGER "trg_estimates_updated_at" BEFORE UPDATE ON "public"."estimates" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_log_department_change" AFTER INSERT OR DELETE OR UPDATE ON "public"."departments" FOR EACH ROW EXECUTE FUNCTION "public"."log_department_change"();

CREATE OR REPLACE TRIGGER "trg_log_worker_department_change" AFTER INSERT OR UPDATE OF "department_id" ON "public"."Workers" FOR EACH ROW EXECUTE FUNCTION "public"."log_worker_department_change"();

CREATE OR REPLACE TRIGGER "trg_notification_outbox_kick" AFTER INSERT ON "public"."notification_outbox" FOR EACH STATEMENT EXECUTE FUNCTION "public"."_notification_outbox_kick"();

CREATE OR REPLACE TRIGGER "trg_notify_estimate_status" AFTER INSERT OR UPDATE OF "status" ON "public"."estimates" FOR EACH ROW EXECUTE FUNCTION "public"."_notify_estimate_status"();

CREATE OR REPLACE TRIGGER "trg_notify_overtime_approval" AFTER INSERT OR UPDATE OF "status" ON "public"."OvertimeApprovals" FOR EACH ROW EXECUTE FUNCTION "public"."_notify_work_approval"();

CREATE OR REPLACE TRIGGER "trg_notify_work_allowance_approval" AFTER INSERT OR UPDATE OF "status" ON "public"."WorkAllowanceApprovals" FOR EACH ROW EXECUTE FUNCTION "public"."_notify_work_approval"();

CREATE OR REPLACE TRIGGER "trg_paid_leave_requests_log_event" AFTER INSERT OR UPDATE OF "status" ON "public"."paid_leave_requests" FOR EACH ROW EXECUTE FUNCTION "public"."_paid_leave_requests_log_event"();

CREATE OR REPLACE TRIGGER "trg_paid_leave_requests_notify" AFTER UPDATE OF "status", "current_step" ON "public"."paid_leave_requests" FOR EACH ROW EXECUTE FUNCTION "public"."_paid_leave_requests_notify"();

CREATE OR REPLACE TRIGGER "trg_paid_leave_requests_requester_name" BEFORE INSERT ON "public"."paid_leave_requests" FOR EACH ROW EXECUTE FUNCTION "public"."_paid_leave_requests_set_requester_name"();

CREATE OR REPLACE TRIGGER "trg_paid_leave_requests_set_group" BEFORE INSERT ON "public"."paid_leave_requests" FOR EACH ROW EXECUTE FUNCTION "public"."_paid_leave_requests_set_group"();

CREATE CONSTRAINT TRIGGER "trg_paid_leave_steps_notify" AFTER INSERT ON "public"."paid_leave_request_steps" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."_paid_leave_steps_notify"();

CREATE OR REPLACE TRIGGER "trg_protect_estimate_approval_columns" BEFORE INSERT OR UPDATE ON "public"."estimates" FOR EACH ROW EXECUTE FUNCTION "public"."protect_estimate_approval_columns"();

CREATE OR REPLACE TRIGGER "trg_protect_estimate_items_content" BEFORE INSERT OR DELETE OR UPDATE ON "public"."estimate_items" FOR EACH ROW EXECUTE FUNCTION "public"."protect_estimate_child_content"();

CREATE OR REPLACE TRIGGER "trg_protect_estimate_sheets_content" BEFORE INSERT OR DELETE OR UPDATE ON "public"."estimate_sheets" FOR EACH ROW EXECUTE FUNCTION "public"."protect_estimate_child_content"();

CREATE OR REPLACE TRIGGER "trg_protect_office_staff_privileged_columns" BEFORE INSERT OR DELETE OR UPDATE ON "public"."office_staff" FOR EACH ROW EXECUTE FUNCTION "public"."protect_office_staff_privileged_columns"();

CREATE OR REPLACE TRIGGER "trg_protect_office_staff_worker_id" BEFORE INSERT OR UPDATE OF "worker_id", "auth_user_id" ON "public"."office_staff" FOR EACH ROW EXECUTE FUNCTION "public"."protect_office_staff_worker_id"();

CREATE OR REPLACE TRIGGER "trg_protect_workers_auth_user_id" BEFORE INSERT OR DELETE OR UPDATE ON "public"."Workers" FOR EACH ROW EXECUTE FUNCTION "public"."protect_workers_auth_user_id"();

CREATE OR REPLACE TRIGGER "trg_protect_workers_subcontractor_row" BEFORE INSERT OR DELETE OR UPDATE ON "public"."Workers" FOR EACH ROW EXECUTE FUNCTION "public"."protect_workers_subcontractor_row"();

CREATE OR REPLACE TRIGGER "trg_reprice_records_after_ukeoi_change" AFTER DELETE OR UPDATE ON "public"."SubcontractContracts" FOR EACH ROW EXECUTE FUNCTION "public"."reprice_records_after_ukeoi_change"();

CREATE OR REPLACE TRIGGER "trg_subcontractor_record_prepare" BEFORE INSERT OR UPDATE ON "public"."SubcontractorRecords" FOR EACH ROW EXECUTE FUNCTION "public"."subcontractor_record_prepare"();

CREATE OR REPLACE TRIGGER "trg_sync_paid_leave_from_assignment" AFTER INSERT OR DELETE OR UPDATE OF "title", "date", "workerId", "projectId" ON "public"."Assignments" FOR EACH ROW EXECUTE FUNCTION "public"."sync_paid_leave_from_assignment"();

CREATE OR REPLACE TRIGGER "trg_sync_subcontractor_worker" AFTER INSERT OR UPDATE ON "public"."Subcontractors" FOR EACH ROW EXECUTE FUNCTION "public"."sync_subcontractor_worker"();

CREATE OR REPLACE TRIGGER "workers_unset_site_manager_before_delete" BEFORE DELETE ON "public"."Workers" FOR EACH ROW EXECUTE FUNCTION "public"."_unset_site_manager_on_worker_delete"();

ALTER TABLE ONLY "public"."AssignmentCellComments"
    ADD CONSTRAINT "AssignmentCellComments_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."Assignments"
    ADD CONSTRAINT "Assignments_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "public"."Projects"("id");

ALTER TABLE ONLY "public"."Assignments"
    ADD CONSTRAINT "Assignments_projectTaskId_fkey" FOREIGN KEY ("projectTaskId") REFERENCES "public"."ProjectTasks"("id");

ALTER TABLE ONLY "public"."Assignments"
    ADD CONSTRAINT "Assignments_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "public"."Workers"("id");

ALTER TABLE ONLY "public"."InventoryItems"
    ADD CONSTRAINT "InventoryItems_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "public"."Warehouses"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."InventoryItems"
    ADD CONSTRAINT "InventoryItems_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."OvertimeApprovals"
    ADD CONSTRAINT "OvertimeApprovals_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ProjectSuspensions"
    ADD CONSTRAINT "ProjectSuspensions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ProjectTasks"
    ADD CONSTRAINT "ProjectTasks_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "public"."Projects"("id");

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "public"."Customers"("id");

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_foreman_worker_id_fkey" FOREIGN KEY ("foreman_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_site_manager_1_worker_id_fkey" FOREIGN KEY ("site_manager_1_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_site_manager_2_worker_id_fkey" FOREIGN KEY ("site_manager_2_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_site_manager_3_worker_id_fkey" FOREIGN KEY ("site_manager_3_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."Projects"
    ADD CONSTRAINT "Projects_site_manager_4_worker_id_fkey" FOREIGN KEY ("site_manager_4_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."PurchaseRecords"
    ADD CONSTRAINT "PurchaseRecords_paint_product_id_fkey" FOREIGN KEY ("paint_product_id") REFERENCES "public"."paint_products"("id");

ALTER TABLE ONLY "public"."PurchaseRecords"
    ADD CONSTRAINT "PurchaseRecords_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."SubcontractContracts"
    ADD CONSTRAINT "SubcontractContracts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."SubcontractContracts"
    ADD CONSTRAINT "SubcontractContracts_subcontractor_id_fkey" FOREIGN KEY ("subcontractor_id") REFERENCES "public"."Subcontractors"("id");

ALTER TABLE ONLY "public"."SubcontractorRecords"
    ADD CONSTRAINT "SubcontractorRecords_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."SupplierLedgerEntries"
    ADD CONSTRAINT "SupplierLedgerEntries_paint_product_id_fkey" FOREIGN KEY ("paint_product_id") REFERENCES "public"."paint_products"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."SupplierLedgerEntries"
    ADD CONSTRAINT "SupplierLedgerEntries_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."TaskRecords"
    ADD CONSTRAINT "TaskRecords_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "public"."TaskRecords"
    ADD CONSTRAINT "TaskRecords_project_task_id_fkey" FOREIGN KEY ("project_task_id") REFERENCES "public"."ProjectTasks"("id") ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY "public"."WorkAllowanceApprovals"
    ADD CONSTRAINT "WorkAllowanceApprovals_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."WorkerCertifications"
    ADD CONSTRAINT "WorkerCertifications_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "public"."Workers"("id");

ALTER TABLE ONLY "public"."WorkerDailyDepartures"
    ADD CONSTRAINT "WorkerDailyDepartures_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "Workers_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."coating_system_abbreviations"
    ADD CONSTRAINT "coating_system_abbreviations_abbreviation_id_fkey" FOREIGN KEY ("abbreviation_id") REFERENCES "public"."paint_abbreviations"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."coating_system_abbreviations"
    ADD CONSTRAINT "coating_system_abbreviations_coating_system_id_fkey" FOREIGN KEY ("coating_system_id") REFERENCES "public"."coating_systems"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."coating_system_steps"
    ADD CONSTRAINT "coating_system_steps_coating_system_id_fkey" FOREIGN KEY ("coating_system_id") REFERENCES "public"."coating_systems"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."coating_system_steps"
    ADD CONSTRAINT "coating_system_steps_process_role_id_fkey" FOREIGN KEY ("process_role_id") REFERENCES "public"."paint_process_roles"("id");

ALTER TABLE ONLY "public"."coating_system_steps"
    ADD CONSTRAINT "coating_system_steps_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."paint_products"("id");

ALTER TABLE ONLY "public"."coating_system_variants"
    ADD CONSTRAINT "coating_system_variants_coating_system_id_fkey" FOREIGN KEY ("coating_system_id") REFERENCES "public"."coating_systems"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."coating_systems"
    ADD CONSTRAINT "coating_systems_primary_product_id_fkey" FOREIGN KEY ("primary_product_id") REFERENCES "public"."paint_products"("id");

ALTER TABLE ONLY "public"."departments"
    ADD CONSTRAINT "departments_head_worker_id_fkey" FOREIGN KEY ("head_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."departments"
    ADD CONSTRAINT "departments_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."departments"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."estimate_items"
    ADD CONSTRAINT "estimate_items_estimate_id_fkey" FOREIGN KEY ("estimate_id") REFERENCES "public"."estimates"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."estimate_items"
    ADD CONSTRAINT "estimate_items_linked_category_item_id_fkey" FOREIGN KEY ("linked_category_item_id") REFERENCES "public"."estimate_items"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."estimate_items"
    ADD CONSTRAINT "estimate_items_linked_sheet_id_fkey" FOREIGN KEY ("linked_sheet_id") REFERENCES "public"."estimate_sheets"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."estimate_items"
    ADD CONSTRAINT "estimate_items_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."estimate_items"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."estimate_items"
    ADD CONSTRAINT "estimate_items_sheet_id_fkey" FOREIGN KEY ("sheet_id") REFERENCES "public"."estimate_sheets"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."estimate_sheets"
    ADD CONSTRAINT "estimate_sheets_estimate_id_fkey" FOREIGN KEY ("estimate_id") REFERENCES "public"."estimates"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_approver_staff_id_fkey" FOREIGN KEY ("approver_staff_id") REFERENCES "public"."office_staff"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."Workers"("id");

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."Customers"("id");

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "public"."Projects"("id");

ALTER TABLE ONLY "public"."estimates"
    ADD CONSTRAINT "estimates_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "public"."office_staff"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."office_staff"
    ADD CONSTRAINT "office_staff_auth_user_id_fkey" FOREIGN KEY ("auth_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."office_staff"
    ADD CONSTRAINT "office_staff_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."paid_leave_adjustments"
    ADD CONSTRAINT "paid_leave_adjustments_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "public"."paid_leave_grants"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."paid_leave_events"
    ADD CONSTRAINT "paid_leave_events_decided_by_worker_id_fkey" FOREIGN KEY ("decided_by_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."paid_leave_events"
    ADD CONSTRAINT "paid_leave_events_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."paid_leave_requests"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paid_leave_grants"
    ADD CONSTRAINT "paid_leave_grants_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "public"."Workers"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."paid_leave_request_steps"
    ADD CONSTRAINT "paid_leave_request_steps_approver_worker_id_fkey" FOREIGN KEY ("approver_worker_id") REFERENCES "public"."Workers"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."paid_leave_request_steps"
    ADD CONSTRAINT "paid_leave_request_steps_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."paid_leave_requests"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paid_leave_requests"
    ADD CONSTRAINT "paid_leave_requests_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "public"."Workers"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."paid_leave_usages"
    ADD CONSTRAINT "paid_leave_usages_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "public"."paid_leave_grants"("id") ON DELETE RESTRICT;

ALTER TABLE ONLY "public"."paid_leave_usages"
    ADD CONSTRAINT "paid_leave_usages_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "public"."paid_leave_requests"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paint_classification_tags"
    ADD CONSTRAINT "paint_classification_tags_axis_id_fkey" FOREIGN KEY ("axis_id") REFERENCES "public"."paint_classification_axes"("id");

ALTER TABLE ONLY "public"."paint_product_standards"
    ADD CONSTRAINT "paint_product_standards_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."paint_products"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paint_product_standards"
    ADD CONSTRAINT "paint_product_standards_standard_id_fkey" FOREIGN KEY ("standard_id") REFERENCES "public"."paint_standards"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paint_product_tags"
    ADD CONSTRAINT "paint_product_tags_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."paint_products"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paint_product_tags"
    ADD CONSTRAINT "paint_product_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "public"."paint_classification_tags"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."paint_products"
    ADD CONSTRAINT "paint_products_manufacturer_id_fkey" FOREIGN KEY ("manufacturer_id") REFERENCES "public"."paint_manufacturers"("id");

ALTER TABLE ONLY "public"."paint_products"
    ADD CONSTRAINT "paint_products_process_role_id_fkey" FOREIGN KEY ("process_role_id") REFERENCES "public"."paint_process_roles"("id");

ALTER TABLE ONLY "public"."SubcontractorRecords"
    ADD CONSTRAINT "subcontractor_records_subcontractor_id_fkey" FOREIGN KEY ("subcontractor_id") REFERENCES "public"."Subcontractors"("id");

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "workers_auth_user_id_fkey" FOREIGN KEY ("auth_user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."Workers"
    ADD CONSTRAINT "workers_subcontractor_id_fkey" FOREIGN KEY ("subcontractor_id") REFERENCES "public"."Subcontractors"("id");

ALTER TABLE "public"."AssignmentCellComments" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."Assignments" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."CertificationNames" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."CompanyHolidays" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."Customers" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."InventoryItems" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."OvertimeApprovals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ProjectSuspensions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ProjectTasks" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."Projects" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."PurchaseRecords" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."SubcontractContracts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."SubcontractorRecords" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."Subcontractors" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."SupplierLedgerEntries" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."TaskRecords" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."Warehouses" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."WorkAllowanceApprovals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."WorkerCertifications" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."WorkerDailyBreakSettings" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."WorkerDailyDepartures" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."Workers" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "assignment_cell_comments_office_all" ON "public"."AssignmentCellComments" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "assignment_cell_comments_select_worker_viewer" ON "public"."AssignmentCellComments" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

CREATE POLICY "assignments_office_all" ON "public"."Assignments" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "assignments_select_worker_viewer" ON "public"."Assignments" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

CREATE POLICY "certificationnames_office_all" ON "public"."CertificationNames" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "certificationnames_select_worker" ON "public"."CertificationNames" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = 'worker'::"text"));

ALTER TABLE "public"."coating_system_abbreviations" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "coating_system_abbreviations_office_all" ON "public"."coating_system_abbreviations" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "coating_system_abbreviations_select_worker_viewer" ON "public"."coating_system_abbreviations" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."coating_system_steps" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "coating_system_steps_office_all" ON "public"."coating_system_steps" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "coating_system_steps_select_worker_viewer" ON "public"."coating_system_steps" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."coating_system_variants" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "coating_system_variants_office_all" ON "public"."coating_system_variants" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "coating_system_variants_select_worker_viewer" ON "public"."coating_system_variants" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."coating_systems" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "coating_systems_office_all" ON "public"."coating_systems" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "coating_systems_select_worker_viewer" ON "public"."coating_systems" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

CREATE POLICY "company_holidays_office_all" ON "public"."CompanyHolidays" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "company_holidays_select_worker_viewer" ON "public"."CompanyHolidays" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."cost_settings" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "cost_settings_admin_update" ON "public"."cost_settings" FOR UPDATE TO "authenticated" USING ("public"."is_admin"()) WITH CHECK ("public"."is_admin"());

CREATE POLICY "cost_settings_office_select" ON "public"."cost_settings" FOR SELECT TO "authenticated" USING ("public"."is_office_or_admin"());

CREATE POLICY "customers_office_all" ON "public"."Customers" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

ALTER TABLE "public"."departments" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "departments_select_authenticated" ON "public"."departments" FOR SELECT TO "authenticated" USING (true);

CREATE POLICY "departments_write_office" ON "public"."departments" TO "authenticated" USING ("public"."is_office_or_admin"()) WITH CHECK ("public"."is_office_or_admin"());

ALTER TABLE "public"."estimate_items" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "estimate_items_office_all" ON "public"."estimate_items" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

ALTER TABLE "public"."estimate_sheets" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "estimate_sheets_office_all" ON "public"."estimate_sheets" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

ALTER TABLE "public"."estimates" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "estimates_office_delete" ON "public"."estimates" FOR DELETE TO "authenticated" USING ((("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")) AND ("deleted_at" IS NULL)));

CREATE POLICY "estimates_office_insert" ON "public"."estimates" FOR INSERT TO "authenticated" WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "estimates_office_select" ON "public"."estimates" FOR SELECT TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "estimates_office_update" ON "public"."estimates" FOR UPDATE TO "authenticated" USING ((("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")) AND ("deleted_at" IS NULL))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "inventory_items_staff_all" ON "public"."InventoryItems" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = ANY (ARRAY['office'::"text", 'worker'::"text"])))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = ANY (ARRAY['office'::"text", 'worker'::"text"]))));

ALTER TABLE "public"."lineworks_dispatch_token" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."notification_outbox" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "notification_outbox_select_office" ON "public"."notification_outbox" FOR SELECT TO "authenticated" USING ("public"."is_office_or_admin"());

ALTER TABLE "public"."office_staff" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "office_staff_delete_admin" ON "public"."office_staff" FOR DELETE TO "authenticated" USING ("public"."is_admin"());

CREATE POLICY "office_staff_insert_admin" ON "public"."office_staff" FOR INSERT TO "authenticated" WITH CHECK ("public"."is_admin"());

CREATE POLICY "office_staff_select" ON "public"."office_staff" FOR SELECT TO "authenticated" USING ((("auth_user_id" = "auth"."uid"()) OR "public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "office_staff_update_admin_or_self" ON "public"."office_staff" FOR UPDATE TO "authenticated" USING (("public"."is_admin"() OR ("auth_user_id" = "auth"."uid"()))) WITH CHECK (("public"."is_admin"() OR ("auth_user_id" = "auth"."uid"())));

ALTER TABLE "public"."organization_change_logs" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "organization_change_logs_select_office" ON "public"."organization_change_logs" FOR SELECT TO "authenticated" USING ("public"."is_office_or_admin"());

CREATE POLICY "overtime_approvals_office_all" ON "public"."OvertimeApprovals" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "overtime_approvals_select_worker" ON "public"."OvertimeApprovals" FOR SELECT TO "authenticated" USING ((( SELECT "public"."is_personal_worker"() AS "is_personal_worker") AND (("btrim"("worker_name") = ( SELECT "public"."current_worker_name"() AS "current_worker_name")) OR (("project_id" = ANY (( SELECT "public"."my_foreman_project_ids"() AS "my_foreman_project_ids")::bigint[])) AND (NOT (((("project_id")::"text" || ':'::"text") || "btrim"("worker_name")) = ANY (( SELECT "public"."my_site_manager_member_keys"() AS "my_site_manager_member_keys")::"text"[])))) OR (("project_id" = ANY (( SELECT "public"."my_site_manager_approver_project_ids"() AS "my_site_manager_approver_project_ids")::bigint[])) AND (((("project_id")::"text" || ':'::"text") || "btrim"("worker_name")) = ANY (( SELECT "public"."my_site_manager_member_keys"() AS "my_site_manager_member_keys")::"text"[]))))));

ALTER TABLE "public"."paid_leave_adjustments" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paid_leave_adjustments_select" ON "public"."paid_leave_adjustments" FOR SELECT TO "authenticated" USING (("public"."is_office_or_admin"() OR (EXISTS ( SELECT 1
   FROM "public"."paid_leave_grants" "g"
  WHERE (("g"."id" = "paid_leave_adjustments"."grant_id") AND ("g"."worker_id" = "public"."current_employee_id"()))))));

ALTER TABLE "public"."paid_leave_events" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paid_leave_events_select" ON "public"."paid_leave_events" FOR SELECT TO "authenticated" USING ("public"."is_office_or_admin"());

ALTER TABLE "public"."paid_leave_grants" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paid_leave_grants_select" ON "public"."paid_leave_grants" FOR SELECT TO "authenticated" USING (("public"."is_office_or_admin"() OR ("worker_id" = "public"."current_employee_id"())));

ALTER TABLE "public"."paid_leave_request_steps" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paid_leave_request_steps_select" ON "public"."paid_leave_request_steps" FOR SELECT TO "authenticated" USING (("public"."is_office_or_admin"() OR (EXISTS ( SELECT 1
   FROM "public"."paid_leave_requests" "r"
  WHERE (("r"."id" = "paid_leave_request_steps"."request_id") AND ("r"."worker_id" = "public"."current_employee_id"())))) OR "public"."_is_paid_leave_approver"("request_id")));

ALTER TABLE "public"."paid_leave_requests" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paid_leave_requests_select" ON "public"."paid_leave_requests" FOR SELECT TO "authenticated" USING (("public"."is_office_or_admin"() OR ("worker_id" = "public"."current_employee_id"()) OR "public"."_is_paid_leave_approver"("id")));

ALTER TABLE "public"."paid_leave_usages" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paid_leave_usages_select" ON "public"."paid_leave_usages" FOR SELECT TO "authenticated" USING (("public"."is_office_or_admin"() OR (EXISTS ( SELECT 1
   FROM "public"."paid_leave_requests" "r"
  WHERE (("r"."id" = "paid_leave_usages"."request_id") AND ("r"."worker_id" = "public"."current_employee_id"()))))));

ALTER TABLE "public"."paint_abbreviations" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_abbreviations_office_all" ON "public"."paint_abbreviations" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_abbreviations_select_worker_viewer" ON "public"."paint_abbreviations" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_classification_axes" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_classification_axes_office_all" ON "public"."paint_classification_axes" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_classification_axes_select_worker_viewer" ON "public"."paint_classification_axes" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_classification_tags" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_classification_tags_office_all" ON "public"."paint_classification_tags" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_classification_tags_select_worker_viewer" ON "public"."paint_classification_tags" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_manufacturers" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_manufacturers_office_all" ON "public"."paint_manufacturers" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_manufacturers_select_worker_viewer" ON "public"."paint_manufacturers" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_process_roles" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_process_roles_office_all" ON "public"."paint_process_roles" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_process_roles_select_worker_viewer" ON "public"."paint_process_roles" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_product_standards" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_product_standards_office_all" ON "public"."paint_product_standards" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_product_standards_select_worker_viewer" ON "public"."paint_product_standards" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_product_tags" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_product_tags_office_all" ON "public"."paint_product_tags" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_product_tags_select_worker_viewer" ON "public"."paint_product_tags" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_products" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_products_office_all" ON "public"."paint_products" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_products_select_worker_viewer" ON "public"."paint_products" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."paint_standards" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "paint_standards_office_all" ON "public"."paint_standards" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "paint_standards_select_worker_viewer" ON "public"."paint_standards" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

ALTER TABLE "public"."password_change_log_reads" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."password_change_log_state" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."password_change_logs" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "password_change_logs_select_system_admin" ON "public"."password_change_logs" FOR SELECT TO "authenticated" USING ("public"."is_system_admin"());

CREATE POLICY "project_suspensions_office_all" ON "public"."ProjectSuspensions" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "project_suspensions_select_worker_viewer" ON "public"."ProjectSuspensions" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['worker'::"text", 'viewer'::"text"])));

CREATE POLICY "project_tasks_office_all" ON "public"."ProjectTasks" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "project_tasks_select_worker" ON "public"."ProjectTasks" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = 'worker'::"text"));

CREATE POLICY "projects_office_all" ON "public"."Projects" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "purchase_records_office_select" ON "public"."PurchaseRecords" FOR SELECT TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

ALTER TABLE "public"."schedule_share" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "schedule_share_admin_all" ON "public"."schedule_share" TO "authenticated" USING (COALESCE("public"."is_admin"(), false)) WITH CHECK (COALESCE("public"."is_admin"(), false));

CREATE POLICY "subcontract_contracts_office_all" ON "public"."SubcontractContracts" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "subcontractor_records_office_all" ON "public"."SubcontractorRecords" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "subcontractors_office_all" ON "public"."Subcontractors" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "supplier_ledger_office_all" ON "public"."SupplierLedgerEntries" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

ALTER TABLE "public"."system_settings" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "system_settings_admin_all" ON "public"."system_settings" TO "authenticated" USING ("public"."is_admin"()) WITH CHECK ("public"."is_admin"());

CREATE POLICY "system_settings_select_staff" ON "public"."system_settings" FOR SELECT TO "authenticated" USING (("public"."current_staff_role"() = ANY (ARRAY['office'::"text", 'worker'::"text", 'viewer'::"text"])));

CREATE POLICY "task_records_office_all" ON "public"."TaskRecords" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "task_records_select_worker" ON "public"."TaskRecords" FOR SELECT TO "authenticated" USING ((( SELECT "public"."is_personal_worker"() AS "is_personal_worker") AND (("btrim"("worker_name") = ( SELECT "public"."current_worker_name"() AS "current_worker_name")) OR ("project_id" = ANY (( SELECT "public"."my_foreman_project_ids"() AS "my_foreman_project_ids")::bigint[])))));

CREATE POLICY "warehouses_staff_all" ON "public"."Warehouses" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = ANY (ARRAY['office'::"text", 'worker'::"text"])))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = ANY (ARRAY['office'::"text", 'worker'::"text"]))));

CREATE POLICY "work_allowance_approvals_office_all" ON "public"."WorkAllowanceApprovals" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "work_allowance_approvals_select_worker" ON "public"."WorkAllowanceApprovals" FOR SELECT TO "authenticated" USING ((( SELECT "public"."is_personal_worker"() AS "is_personal_worker") AND (("btrim"("worker_name") = ( SELECT "public"."current_worker_name"() AS "current_worker_name")) OR ("project_id" = ANY (( SELECT "public"."my_foreman_project_ids"() AS "my_foreman_project_ids")::bigint[])))));

CREATE POLICY "worker_certifications_office_all" ON "public"."WorkerCertifications" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "worker_daily_break_settings_office_all" ON "public"."WorkerDailyBreakSettings" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "worker_daily_break_settings_select_own" ON "public"."WorkerDailyBreakSettings" FOR SELECT TO "authenticated" USING ((( SELECT "public"."is_personal_worker"() AS "is_personal_worker") AND ("btrim"("worker_name") = ( SELECT "public"."current_worker_name"() AS "current_worker_name"))));

CREATE POLICY "worker_daily_departures_office_select" ON "public"."WorkerDailyDepartures" FOR SELECT TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

CREATE POLICY "worker_daily_departures_select_own" ON "public"."WorkerDailyDepartures" FOR SELECT TO "authenticated" USING ((( SELECT "public"."is_personal_worker"() AS "is_personal_worker") AND ("btrim"("worker_name") = ( SELECT "public"."current_worker_name"() AS "current_worker_name"))));

CREATE POLICY "workers_office_all" ON "public"."Workers" TO "authenticated" USING (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text"))) WITH CHECK (("public"."is_admin"() OR ("public"."current_staff_role"() = 'office'::"text")));

GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";

REVOKE ALL ON FUNCTION "public"."_active_worker_id_by_name"("p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_active_worker_id_by_name"("p_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_allocate_paid_leave_usage"("p_request_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_allocate_paid_leave_usage"("p_request_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_approver_name"("p_declared_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_approver_name"("p_declared_name" "text") TO "service_role";

GRANT ALL ON TABLE "public"."office_staff" TO "anon";
GRANT ALL ON TABLE "public"."office_staff" TO "authenticated";
GRANT ALL ON TABLE "public"."office_staff" TO "service_role";

REVOKE ALL ON FUNCTION "public"."_assert_staff_linkable"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_staff_linkable"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean) TO "service_role";

GRANT ALL ON TABLE "public"."Workers" TO "anon";
GRANT ALL ON TABLE "public"."Workers" TO "authenticated";
GRANT ALL ON TABLE "public"."Workers" TO "service_role";

REVOKE ALL ON FUNCTION "public"."_assert_worker_mergeable"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_assert_worker_mergeable"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_break_overlap_minutes"("p_worker" "text", "p_date" "date", "p_from" numeric, "p_to" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_break_overlap_minutes"("p_worker" "text", "p_date" "date", "p_from" numeric, "p_to" numeric) TO "service_role";

GRANT ALL ON FUNCTION "public"."_calc_early_overtime_hours"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric) TO "anon";
GRANT ALL ON FUNCTION "public"."_calc_early_overtime_hours"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."_calc_early_overtime_hours"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_calc_early_split"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric, "p_date" "date", "p_project_id" bigint, OUT "early_ok" numeric, OUT "early_unapproved" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_calc_early_split"("p_start" time without time zone, "p_end" time without time zone, "p_overtime" numeric, "p_date" "date", "p_project_id" bigint, OUT "early_ok" numeric, OUT "early_unapproved" numeric) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_copy_hourly_wage_to_cost_settings"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_copy_hourly_wage_to_cost_settings"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_create_paid_leave_request"("p_worker_id" bigint, "p_date" "date", "p_part" "text", "p_source" "text", "p_reason" "text", "p_assignment_id" bigint, "p_insufficient" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_create_paid_leave_request"("p_worker_id" bigint, "p_date" "date", "p_part" "text", "p_source" "text", "p_reason" "text", "p_assignment_id" bigint, "p_insufficient" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_delete_paid_leave_assignment"("p_assignment_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_delete_paid_leave_assignment"("p_assignment_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_early_rule_active"("p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_early_rule_active"("p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_early_rule_start_date"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_early_rule_start_date"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_effective_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_effective_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_enqueue_cert_expiry_digest"("p_today" "date", "p_days" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enqueue_cert_expiry_digest"("p_today" "date", "p_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_enqueue_notification"("p_kind" "text", "p_source_table" "text", "p_source_id" bigint, "p_recipient_type" "text", "p_recipient_id" bigint, "p_message" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enqueue_notification"("p_kind" "text", "p_source_table" "text", "p_source_id" bigint, "p_recipient_type" "text", "p_recipient_id" bigint, "p_message" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_enqueue_paid_leave_reminders"("p_today" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enqueue_paid_leave_reminders"("p_today" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_enqueue_paid_leave_to_office"("p_kind" "text", "p_request_id" bigint, "p_message" "text", "p_except_worker" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enqueue_paid_leave_to_office"("p_kind" "text", "p_request_id" bigint, "p_message" "text", "p_except_worker" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_enqueue_paid_leave_to_worker"("p_kind" "text", "p_request_id" bigint, "p_worker_id" bigint, "p_message" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_enqueue_paid_leave_to_worker"("p_kind" "text", "p_request_id" bigint, "p_worker_id" bigint, "p_message" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."_fmt_hours"("p" numeric) TO "anon";
GRANT ALL ON FUNCTION "public"."_fmt_hours"("p" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."_fmt_hours"("p" numeric) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_insert_paid_leave_assignment"("p_worker_id" bigint, "p_date" "date", "p_part" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_insert_paid_leave_assignment"("p_worker_id" bigint, "p_date" "date", "p_part" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_is_non_working_day"("p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_is_non_working_day"("p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_is_paid_leave_approver"("p_request_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_is_paid_leave_approver"("p_request_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."_is_paid_leave_approver"("p_request_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_kick_lineworks_dispatch"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_kick_lineworks_dispatch"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_late_overtime_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_late_overtime_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") TO "service_role";

GRANT ALL ON FUNCTION "public"."_leave_part"("p_title" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."_leave_part"("p_title" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_leave_part"("p_title" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_leave_target_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_leave_target_worker"("p_worker_id" bigint, "p_worker_name" "text", OUT "worker_id" bigint, OUT "worker_name" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."_leave_weight"("p_title" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."_leave_weight"("p_title" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_leave_weight"("p_title" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_lineworks_dispatch_tick"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_lineworks_dispatch_tick"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_lineworks_dispatch_url"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_lineworks_dispatch_url"() TO "service_role";

GRANT ALL ON FUNCTION "public"."_nonnull_all_distinct"("p_ids" bigint[]) TO "anon";
GRANT ALL ON FUNCTION "public"."_nonnull_all_distinct"("p_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."_nonnull_all_distinct"("p_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_notification_outbox_kick"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_notification_outbox_kick"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_notify_estimate_status"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_notify_estimate_status"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_notify_paid_leave_pending"("p_request_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_notify_paid_leave_pending"("p_request_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_notify_paid_leave_pending_many"("p_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_notify_paid_leave_pending_many"("p_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_notify_work_approval"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_notify_work_approval"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_available"("p_worker_id" bigint, "p_date" "date", "p_exclude_request" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_available"("p_worker_id" bigint, "p_date" "date", "p_exclude_request" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_current_approver"("p_request_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_current_approver"("p_request_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_event_decider"("p_approver" bigint, "p_decided_by" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_event_decider"("p_approver" bigint, "p_decided_by" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_grant_remaining"("p_grant_id" bigint, "p_exclude_request" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_grant_remaining"("p_grant_id" bigint, "p_exclude_request" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_in_batch"("p_group" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_in_batch"("p_group" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_on_assignment_added"("p_assignment_id" bigint, "p_worker_id" bigint, "p_date" "date", "p_part" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_on_assignment_added"("p_assignment_id" bigint, "p_worker_id" bigint, "p_date" "date", "p_part" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_on_assignment_removed"("p_assignment_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_on_assignment_removed"("p_assignment_id" bigint) TO "service_role";

GRANT ALL ON FUNCTION "public"."_paid_leave_part"("p_title" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."_paid_leave_part"("p_title" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_paid_leave_part"("p_title" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_range_text"("p_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_range_text"("p_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_requests_log_event"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_requests_log_event"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_requests_notify"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_requests_notify"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_requests_set_group"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_requests_set_group"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_requests_set_requester_name"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_requests_set_requester_name"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_steps_notify"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_steps_notify"() TO "service_role";

GRANT ALL ON FUNCTION "public"."_paid_leave_title"("p_part" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."_paid_leave_title"("p_part" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."_paid_leave_title"("p_part" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_was_notified"("p_kind" "text", "p_request_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_was_notified"("p_kind" "text", "p_request_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_paid_leave_when"("p_date" "date", "p_part" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_paid_leave_when"("p_date" "date", "p_part" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_project_label"("p_project_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_project_label"("p_project_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_projects_link_supplier_ledger"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_projects_link_supplier_ledger"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_put_worker_departure"("p_worker" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_put_worker_departure"("p_worker" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_reallocate_paid_leave_requests"("p_request_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_reallocate_paid_leave_requests"("p_request_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."_refresh_worker_departure"("p_worker" "text", "p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_refresh_worker_departure"("p_worker" "text", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_subcontractor_in_ukeoi"("p_project_id" bigint, "p_subcontractor_id" bigint, "p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_subcontractor_in_ukeoi"("p_project_id" bigint, "p_subcontractor_id" bigint, "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_supplier_ledger_link_project"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_supplier_ledger_link_project"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_sync_overtime_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_total" numeric, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_sync_overtime_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_total" numeric, "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_sync_overtime_approval_from_records"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_sync_overtime_approval_from_records"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_sync_task_record_approvals"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_overtime" boolean, "p_allowance" boolean, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_sync_task_record_approvals"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_overtime" boolean, "p_allowance" boolean, "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_sync_work_allowance_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_task_names" "text"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_sync_work_allowance_approval"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date", "p_task_names" "text"[]) TO "service_role";

GRANT ALL ON FUNCTION "public"."_task_records_refresh_departure"() TO "anon";
GRANT ALL ON FUNCTION "public"."_task_records_refresh_departure"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."_task_records_refresh_departure"() TO "service_role";

GRANT ALL ON FUNCTION "public"."_task_records_set_early_overtime"() TO "anon";
GRANT ALL ON FUNCTION "public"."_task_records_set_early_overtime"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."_task_records_set_early_overtime"() TO "service_role";

GRANT ALL ON FUNCTION "public"."_time_minutes"("p_time" time without time zone) TO "anon";
GRANT ALL ON FUNCTION "public"."_time_minutes"("p_time" time without time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."_time_minutes"("p_time" time without time zone) TO "service_role";

GRANT ALL ON FUNCTION "public"."_today_jst"() TO "anon";
GRANT ALL ON FUNCTION "public"."_today_jst"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."_today_jst"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_touch_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_touch_updated_at"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_try_parse_date"("p" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_try_parse_date"("p" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_unapproved_early_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_unapproved_early_total"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."_unset_site_manager_on_worker_delete"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_unset_site_manager_on_worker_delete"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."_unset_site_manager_on_worker_delete"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."_upsert_task_record"("p_row" "jsonb", "p_project_id" bigint, "p_date" "date", "p_worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."_upsert_task_record"("p_row" "jsonb", "p_project_id" bigint, "p_date" "date", "p_worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."acknowledge_approvals"("p_worker_name" "text", "p_worker_id" bigint, "p_overtime_ids" bigint[], "p_allowance_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."acknowledge_approvals"("p_worker_name" "text", "p_worker_id" bigint, "p_overtime_ids" bigint[], "p_allowance_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."acknowledge_approvals"("p_worker_name" "text", "p_worker_id" bigint, "p_overtime_ids" bigint[], "p_allowance_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."add_paid_leave_adjustment"("p_grant_id" bigint, "p_delta" numeric, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."add_paid_leave_adjustment"("p_grant_id" bigint, "p_delta" numeric, "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."add_paid_leave_adjustment"("p_grant_id" bigint, "p_delta" numeric, "p_reason" "text") TO "service_role";

GRANT ALL ON TABLE "public"."ProjectTasks" TO "anon";
GRANT ALL ON TABLE "public"."ProjectTasks" TO "authenticated";
GRANT ALL ON TABLE "public"."ProjectTasks" TO "service_role";

REVOKE ALL ON FUNCTION "public"."add_project_task"("p_project_id" bigint, "p_name" "text", "p_order" bigint, "p_worker_id" bigint, "p_worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."add_project_task"("p_project_id" bigint, "p_name" "text", "p_order" bigint, "p_worker_id" bigint, "p_worker_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."add_project_task"("p_project_id" bigint, "p_name" "text", "p_order" bigint, "p_worker_id" bigint, "p_worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."admin_delete_task_record"("p_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."admin_delete_task_record"("p_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."admin_delete_task_record"("p_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."admin_update_task_record"("p_id" bigint, "p_changes" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."admin_update_task_record"("p_id" bigint, "p_changes" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."admin_update_task_record"("p_id" bigint, "p_changes" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."approve_estimate"("p_estimate_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."approve_estimate"("p_estimate_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."approve_estimate"("p_estimate_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."approve_overtime"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_hours" numeric, "p_expected_updated_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."approve_overtime"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_hours" numeric, "p_expected_updated_at" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."approve_overtime"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_hours" numeric, "p_expected_updated_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."approve_work_allowance"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_task_names" "text"[], "p_expected_updated_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."approve_work_allowance"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_task_names" "text"[], "p_expected_updated_at" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."approve_work_allowance"("p_id" bigint, "p_approver_name" "text", "p_approver_worker_id" bigint, "p_expected_task_names" "text"[], "p_expected_updated_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."assert_can_delete_worker"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_can_delete_worker"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."assert_can_manage_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_can_manage_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_lock" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."assert_can_manage_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_can_manage_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_lock" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."assert_can_merge_worker_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_lock" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_can_merge_worker_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_lock" boolean) TO "service_role";

GRANT ALL ON FUNCTION "public"."calc_estimate_item_amount"() TO "anon";
GRANT ALL ON FUNCTION "public"."calc_estimate_item_amount"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."calc_estimate_item_amount"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."cancel_paid_leave"("p_request_id" bigint, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_paid_leave"("p_request_id" bigint, "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_paid_leave"("p_request_id" bigint, "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."cancel_paid_leave_group"("p_worker_id" bigint, "p_worker_name" "text", "p_group_id" "uuid", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_paid_leave_group"("p_worker_id" bigint, "p_worker_name" "text", "p_group_id" "uuid", "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."cancel_paid_leave_group"("p_worker_id" bigint, "p_worker_name" "text", "p_group_id" "uuid", "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."check_department_integrity"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."check_department_integrity"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."check_worker_department"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."check_worker_department"() TO "service_role";

GRANT ALL ON TABLE "public"."notification_outbox" TO "service_role";
GRANT SELECT ON TABLE "public"."notification_outbox" TO "authenticated";

REVOKE ALL ON FUNCTION "public"."claim_notification_outbox"("p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."claim_notification_outbox"("p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."confirm_subcontract_contract"("p_contract_id" "uuid", "p_unit_price" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."confirm_subcontract_contract"("p_contract_id" "uuid", "p_unit_price" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."confirm_subcontract_contract"("p_contract_id" "uuid", "p_unit_price" numeric) TO "service_role";

REVOKE ALL ON FUNCTION "public"."count_assignment_paid_leave_days"("p_worker_id" bigint, "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."count_assignment_paid_leave_days"("p_worker_id" bigint, "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."count_assignment_paid_leave_days"("p_worker_id" bigint, "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."count_unread_password_change_logs"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."count_unread_password_change_logs"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."count_unread_password_change_logs"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."current_employee_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_employee_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_employee_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."current_staff_role"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_staff_role"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_staff_role"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."current_worker_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_worker_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_worker_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."current_worker_name"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_worker_name"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."current_worker_name"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."decide_paid_leave"("p_request_id" bigint, "p_decision" "text", "p_comment" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."decide_paid_leave"("p_request_id" bigint, "p_decision" "text", "p_comment" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."decide_paid_leave"("p_request_id" bigint, "p_decision" "text", "p_comment" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."decide_paid_leave_group"("p_group_id" "uuid", "p_decision" "text", "p_comment" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."decide_paid_leave_group"("p_group_id" "uuid", "p_decision" "text", "p_comment" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."decide_paid_leave_group"("p_group_id" "uuid", "p_decision" "text", "p_comment" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_paid_leave_adjustment"("p_adjustment_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_paid_leave_adjustment"("p_adjustment_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_paid_leave_adjustment"("p_adjustment_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_paid_leave_events"("p_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_paid_leave_events"("p_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_paid_leave_events"("p_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_paid_leave_grant"("p_grant_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_paid_leave_grant"("p_grant_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_paid_leave_grant"("p_grant_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_project"("p_project_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_project"("p_project_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_project"("p_project_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_staff_with_login"("p_caller" "uuid", "p_staff_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_staff_with_login"("p_caller" "uuid", "p_staff_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_worker_project_day"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_worker_project_day"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."delete_worker_project_day"("p_project_id" bigint, "p_worker_name" "text", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."delete_worker_with_login"("p_caller" "uuid", "p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_worker_with_login"("p_caller" "uuid", "p_worker_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."disable_schedule_share"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."disable_schedule_share"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."disable_schedule_share"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_my_login_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_my_login_id"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_my_login_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_my_worker"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_my_worker"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_my_worker"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_next_estimate_seq"("date_prefix" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_next_estimate_seq"("date_prefix" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_next_estimate_seq"("date_prefix" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_office_staff_emails"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_office_staff_emails"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_office_staff_emails"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_office_staff_login_ids"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_office_staff_login_ids"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_office_staff_login_ids"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_leave_approval_queue"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_paid_leave_approval_queue"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_paid_leave_approval_queue"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_leave_available"("p_date" "date", "p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_paid_leave_available"("p_date" "date", "p_worker_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_paid_leave_available"("p_date" "date", "p_worker_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_leave_balances"("p_worker_id" bigint, "p_on" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_paid_leave_balances"("p_worker_id" bigint, "p_on" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_paid_leave_balances"("p_worker_id" bigint, "p_on" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_leave_feed"("p_days" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_paid_leave_feed"("p_days" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_paid_leave_feed"("p_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_leave_form_data"("p_request_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_paid_leave_form_data"("p_request_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_paid_leave_form_data"("p_request_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_leave_obligations"("p_on" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_paid_leave_obligations"("p_on" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_paid_leave_obligations"("p_on" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_project_cost_summaries"("p_project_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_project_cost_summaries"("p_project_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_project_cost_summaries"("p_project_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_project_delete_impact"("p_project_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_project_delete_impact"("p_project_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_project_delete_impact"("p_project_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_project_ninku_summary"("p_as_of" "date", "p_project_ids" bigint[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_project_ninku_summary"("p_as_of" "date", "p_project_ids" bigint[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_project_ninku_summary"("p_as_of" "date", "p_project_ids" bigint[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_public_schedule"("p_key" "text", "p_start" "date", "p_end" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_public_schedule"("p_key" "text", "p_start" "date", "p_end" "date") TO "anon";
GRANT ALL ON FUNCTION "public"."get_public_schedule"("p_key" "text", "p_start" "date", "p_end" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_public_schedule"("p_key" "text", "p_start" "date", "p_end" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_substitute_holiday_candidates"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_substitute_holiday_candidates"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_substitute_holiday_candidates"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_task_record_presence"("p_start" "date", "p_end" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_task_record_presence"("p_start" "date", "p_end" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_task_record_presence"("p_start" "date", "p_end" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_worker_login_ids"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_worker_login_ids"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_worker_login_ids"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_admin"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_approver_staff"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_approver_staff"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_approver_staff"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_declared_foreman"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_declared_foreman"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_declared_foreman"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_declared_worker"("p_worker_id" bigint, "p_worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_declared_worker"("p_worker_id" bigint, "p_worker_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_declared_worker"("p_worker_id" bigint, "p_worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_office_or_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_office_or_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_office_or_admin"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_personal_worker"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_personal_worker"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_personal_worker"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_project_foreman"("p_project_id" bigint, "p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_project_foreman"("p_project_id" bigint, "p_worker_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_project_foreman"("p_project_id" bigint, "p_worker_id" bigint) TO "service_role";

GRANT ALL ON FUNCTION "public"."is_resigned"("p_resignation_date" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."is_resigned"("p_resignation_date" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_resigned"("p_resignation_date" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_site_manager_approver"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_site_manager_approver"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_site_manager_approver"("p_project_id" bigint, "p_worker_id" bigint, "p_worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_site_manager_member"("p_project_id" bigint, "p_worker_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_site_manager_member"("p_project_id" bigint, "p_worker_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_site_manager_member"("p_project_id" bigint, "p_worker_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_staff"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_staff"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_staff"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_subcontractor_worker"("p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_subcontractor_worker"("p_worker_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_subcontractor_worker"("p_worker_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."is_system_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_system_admin"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_system_admin"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."link_office_staff_auth_user"("p_staff_id" bigint, "p_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."link_office_staff_auth_user"("p_staff_id" bigint, "p_auth_user_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."link_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."link_staff_login"("p_caller" "uuid", "p_staff_id" bigint, "p_auth_user_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."link_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."link_worker_login"("p_caller" "uuid", "p_worker_id" bigint, "p_auth_user_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."link_worker_to_staff_login"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."link_worker_to_staff_login"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_admin_password_reset"("p_caller" "uuid", "p_staff_id" bigint, "p_user_agent" "text", "p_ip_address" "text", "p_forwarded_for" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_admin_password_reset"("p_caller" "uuid", "p_staff_id" bigint, "p_user_agent" "text", "p_ip_address" "text", "p_forwarded_for" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_admin_worker_password_reset"("p_caller" "uuid", "p_worker_id" bigint, "p_user_agent" "text", "p_ip_address" "text", "p_forwarded_for" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_admin_worker_password_reset"("p_caller" "uuid", "p_worker_id" bigint, "p_user_agent" "text", "p_ip_address" "text", "p_forwarded_for" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_department_change"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_department_change"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_password_change"("p_kind" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_password_change"("p_kind" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."log_password_change"("p_kind" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_worker_department_change"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."log_worker_department_change"() TO "service_role";

GRANT ALL ON FUNCTION "public"."login_id_email_domain"() TO "anon";
GRANT ALL ON FUNCTION "public"."login_id_email_domain"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."login_id_email_domain"() TO "service_role";

GRANT ALL ON FUNCTION "public"."login_id_from_email"("p_email" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."login_id_from_email"("p_email" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."login_id_from_email"("p_email" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."mark_password_change_logs_read"("p_until" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."mark_password_change_logs_read"("p_until" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."mark_password_change_logs_read"("p_until" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."merge_worker_login_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_expected_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."merge_worker_login_into_staff"("p_caller" "uuid", "p_worker_id" bigint, "p_staff_id" bigint, "p_expected_auth_user_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."my_foreman_project_ids"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."my_foreman_project_ids"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."my_foreman_project_ids"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."my_site_manager_approver_project_ids"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."my_site_manager_approver_project_ids"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."my_site_manager_approver_project_ids"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."my_site_manager_member_keys"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."my_site_manager_member_keys"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."my_site_manager_member_keys"() TO "service_role";

GRANT ALL ON FUNCTION "public"."normalize_company_name"("p_name" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."normalize_company_name"("p_name" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."normalize_company_name"("p_name" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."overwrite_paste"("paste_data" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."overwrite_paste"("paste_data" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."overwrite_paste"("paste_data" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."protect_estimate_approval_columns"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."protect_estimate_approval_columns"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."protect_estimate_child_content"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."protect_estimate_child_content"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."protect_office_staff_privileged_columns"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."protect_office_staff_privileged_columns"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."protect_office_staff_worker_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."protect_office_staff_worker_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."protect_workers_auth_user_id"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."protect_workers_auth_user_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."protect_workers_subcontractor_row"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."protect_workers_subcontractor_row"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."purge_expired_estimates"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."purge_expired_estimates"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."purge_expired_estimates"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."recalc_project_early_overtime"("p_project_id" bigint, "p_from_date" "date", "p_dry_run" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."recalc_project_early_overtime"("p_project_id" bigint, "p_from_date" "date", "p_dry_run" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."recalc_project_early_overtime"("p_project_id" bigint, "p_from_date" "date", "p_dry_run" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."regenerate_schedule_share_token"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."regenerate_schedule_share_token"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."regenerate_schedule_share_token"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."reorder_projects"("p_ordered_ids" bigint[], "p_moved_id" bigint, "p_status" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reorder_projects"("p_ordered_ids" bigint[], "p_moved_id" bigint, "p_status" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."reorder_projects"("p_ordered_ids" bigint[], "p_moved_id" bigint, "p_status" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."reprice_records_after_ukeoi_change"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reprice_records_after_ukeoi_change"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."request_paid_leave"("p_date" "date", "p_part" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."request_paid_leave"("p_date" "date", "p_part" "text", "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."request_paid_leave"("p_date" "date", "p_part" "text", "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."resolve_approval_chain"("p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."resolve_approval_chain"("p_worker_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."resolve_approval_chain"("p_worker_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."restore_estimate"("p_estimate_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."restore_estimate"("p_estimate_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."restore_estimate"("p_estimate_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."return_estimate"("p_estimate_id" bigint, "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."return_estimate"("p_estimate_id" bigint, "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."return_estimate"("p_estimate_id" bigint, "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_daily_report"("p_payload" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_daily_report"("p_payload" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_daily_report"("p_payload" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_estimate_items_v2"("p_estimate_id" bigint, "p_sheets" "jsonb", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_estimate_items_v2"("p_estimate_id" bigint, "p_sheets" "jsonb", "p_items" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_estimate_items_v2"("p_estimate_id" bigint, "p_sheets" "jsonb", "p_items" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_estimate_v3"("p_estimate_id" bigint, "p_header" "jsonb", "p_sheets" "jsonb", "p_items" "jsonb", "p_submit" boolean, "p_approver_staff_id" integer, "p_expected_updated_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_estimate_v3"("p_estimate_id" bigint, "p_header" "jsonb", "p_sheets" "jsonb", "p_items" "jsonb", "p_submit" boolean, "p_approver_staff_id" integer, "p_expected_updated_at" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_estimate_v3"("p_estimate_id" bigint, "p_header" "jsonb", "p_sheets" "jsonb", "p_items" "jsonb", "p_submit" boolean, "p_approver_staff_id" integer, "p_expected_updated_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_paid_leave_grant"("p_worker_id" bigint, "p_grant_date" "date", "p_days" numeric, "p_source" "text", "p_status" "text", "p_basis" "jsonb", "p_note" "text", "p_expires_on" "date", "p_pre_system_taken_days" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_paid_leave_grant"("p_worker_id" bigint, "p_grant_date" "date", "p_days" numeric, "p_source" "text", "p_status" "text", "p_basis" "jsonb", "p_note" "text", "p_expires_on" "date", "p_pre_system_taken_days" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_paid_leave_grant"("p_worker_id" bigint, "p_grant_date" "date", "p_days" numeric, "p_source" "text", "p_status" "text", "p_basis" "jsonb", "p_note" "text", "p_expires_on" "date", "p_pre_system_taken_days" numeric) TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_worker_day_leave"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date", "p_entries" "jsonb", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_worker_day_leave"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date", "p_entries" "jsonb", "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_worker_day_leave"("p_worker_id" bigint, "p_worker_name" "text", "p_date" "date", "p_entries" "jsonb", "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_worker_departure"("p_worker_name" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone, "p_expected_updated_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_worker_departure"("p_worker_name" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone, "p_expected_updated_at" timestamp with time zone) TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_worker_departure"("p_worker_name" "text", "p_date" "date", "p_project_id" bigint, "p_departure_time" time without time zone, "p_expected_updated_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_worker_leave_range"("p_worker_id" bigint, "p_worker_name" "text", "p_dates" "date"[], "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_worker_leave_range"("p_worker_id" bigint, "p_worker_name" "text", "p_dates" "date"[], "p_reason" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_worker_leave_range"("p_worker_id" bigint, "p_worker_name" "text", "p_dates" "date"[], "p_reason" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."search_estimate_item_suggestions"("p_query" "text", "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."search_estimate_item_suggestions"("p_query" "text", "p_limit" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."search_estimate_item_suggestions"("p_query" "text", "p_limit" integer) TO "service_role";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."staff_id_for_auth_user"("p_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."staff_id_for_auth_user"("p_auth_user_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."subcontractor_record_prepare"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."subcontractor_record_prepare"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."sync_paid_leave_from_assignment"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."sync_paid_leave_from_assignment"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."sync_password_fingerprint"("p_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."sync_password_fingerprint"("p_auth_user_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."sync_subcontractor_worker"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."sync_subcontractor_worker"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."unlink_worker_login"("p_caller" "uuid", "p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."unlink_worker_login"("p_caller" "uuid", "p_worker_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."update_estimate_fixed_fee_defaults"("p_settings" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."update_estimate_fixed_fee_defaults"("p_settings" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_estimate_fixed_fee_defaults"("p_settings" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."withdraw_paid_leave"("p_request_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."withdraw_paid_leave"("p_request_id" bigint) TO "authenticated";
GRANT ALL ON FUNCTION "public"."withdraw_paid_leave"("p_request_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."worker_ban_state"("p_caller" "uuid", "p_worker_id" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."worker_ban_state"("p_caller" "uuid", "p_worker_id" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."worker_id_for_auth_user"("p_auth_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."worker_id_for_auth_user"("p_auth_user_id" "uuid") TO "service_role";

GRANT ALL ON TABLE "public"."AssignmentCellComments" TO "anon";
GRANT ALL ON TABLE "public"."AssignmentCellComments" TO "authenticated";
GRANT ALL ON TABLE "public"."AssignmentCellComments" TO "service_role";

GRANT ALL ON SEQUENCE "public"."AssignmentCellComments_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."AssignmentCellComments_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."AssignmentCellComments_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."Assignments" TO "anon";
GRANT ALL ON TABLE "public"."Assignments" TO "authenticated";
GRANT ALL ON TABLE "public"."Assignments" TO "service_role";

GRANT ALL ON SEQUENCE "public"."Assignments_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Assignments_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Assignments_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."CertificationNames" TO "anon";
GRANT ALL ON TABLE "public"."CertificationNames" TO "authenticated";
GRANT ALL ON TABLE "public"."CertificationNames" TO "service_role";

GRANT ALL ON SEQUENCE "public"."CertificationNames_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."CertificationNames_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."CertificationNames_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."CompanyHolidays" TO "anon";
GRANT ALL ON TABLE "public"."CompanyHolidays" TO "authenticated";
GRANT ALL ON TABLE "public"."CompanyHolidays" TO "service_role";

GRANT ALL ON SEQUENCE "public"."CompanyHolidays_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."CompanyHolidays_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."CompanyHolidays_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."Customers" TO "anon";
GRANT ALL ON TABLE "public"."Customers" TO "authenticated";
GRANT ALL ON TABLE "public"."Customers" TO "service_role";

GRANT ALL ON SEQUENCE "public"."Customers_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Customers_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Customers_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."InventoryItems" TO "anon";
GRANT ALL ON TABLE "public"."InventoryItems" TO "authenticated";
GRANT ALL ON TABLE "public"."InventoryItems" TO "service_role";

GRANT ALL ON SEQUENCE "public"."InventoryItems_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."InventoryItems_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."InventoryItems_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."OvertimeApprovals" TO "anon";
GRANT ALL ON TABLE "public"."OvertimeApprovals" TO "authenticated";
GRANT ALL ON TABLE "public"."OvertimeApprovals" TO "service_role";

GRANT ALL ON SEQUENCE "public"."OvertimeApprovals_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."OvertimeApprovals_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."OvertimeApprovals_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."ProjectSuspensions" TO "anon";
GRANT ALL ON TABLE "public"."ProjectSuspensions" TO "authenticated";
GRANT ALL ON TABLE "public"."ProjectSuspensions" TO "service_role";

GRANT ALL ON SEQUENCE "public"."ProjectSuspensions_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."ProjectSuspensions_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."ProjectSuspensions_id_seq" TO "service_role";

GRANT ALL ON SEQUENCE "public"."ProjectTasks_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."ProjectTasks_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."ProjectTasks_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."Projects" TO "anon";
GRANT ALL ON TABLE "public"."Projects" TO "authenticated";
GRANT ALL ON TABLE "public"."Projects" TO "service_role";

GRANT ALL ON SEQUENCE "public"."Projects_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Projects_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Projects_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."PurchaseRecords" TO "anon";
GRANT ALL ON TABLE "public"."PurchaseRecords" TO "authenticated";
GRANT ALL ON TABLE "public"."PurchaseRecords" TO "service_role";

GRANT ALL ON SEQUENCE "public"."PurchaseRecords_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."PurchaseRecords_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."PurchaseRecords_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."SubcontractContracts" TO "authenticated";
GRANT ALL ON TABLE "public"."SubcontractContracts" TO "service_role";

GRANT ALL ON TABLE "public"."SubcontractorRecords" TO "anon";
GRANT ALL ON TABLE "public"."SubcontractorRecords" TO "authenticated";
GRANT ALL ON TABLE "public"."SubcontractorRecords" TO "service_role";

GRANT ALL ON TABLE "public"."Subcontractors" TO "authenticated";
GRANT ALL ON TABLE "public"."Subcontractors" TO "service_role";

GRANT ALL ON SEQUENCE "public"."Subcontractors_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Subcontractors_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Subcontractors_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."SupplierLedgerEntries" TO "authenticated";
GRANT ALL ON TABLE "public"."SupplierLedgerEntries" TO "service_role";

GRANT ALL ON SEQUENCE "public"."SupplierLedgerEntries_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."SupplierLedgerEntries_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."SupplierLedgerEntries_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."TaskRecords" TO "anon";
GRANT ALL ON TABLE "public"."TaskRecords" TO "authenticated";
GRANT ALL ON TABLE "public"."TaskRecords" TO "service_role";

GRANT ALL ON SEQUENCE "public"."TaskRecords_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."TaskRecords_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."TaskRecords_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."Warehouses" TO "anon";
GRANT ALL ON TABLE "public"."Warehouses" TO "authenticated";
GRANT ALL ON TABLE "public"."Warehouses" TO "service_role";

GRANT ALL ON SEQUENCE "public"."Warehouses_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Warehouses_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Warehouses_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."WorkAllowanceApprovals" TO "anon";
GRANT ALL ON TABLE "public"."WorkAllowanceApprovals" TO "authenticated";
GRANT ALL ON TABLE "public"."WorkAllowanceApprovals" TO "service_role";

GRANT ALL ON SEQUENCE "public"."WorkAllowanceApprovals_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."WorkAllowanceApprovals_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."WorkAllowanceApprovals_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."WorkerCertifications" TO "anon";
GRANT ALL ON TABLE "public"."WorkerCertifications" TO "authenticated";
GRANT ALL ON TABLE "public"."WorkerCertifications" TO "service_role";

GRANT ALL ON SEQUENCE "public"."WorkerCertifications_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."WorkerCertifications_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."WorkerCertifications_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."WorkerDailyBreakSettings" TO "anon";
GRANT ALL ON TABLE "public"."WorkerDailyBreakSettings" TO "authenticated";
GRANT ALL ON TABLE "public"."WorkerDailyBreakSettings" TO "service_role";

GRANT ALL ON TABLE "public"."WorkerDailyDepartures" TO "authenticated";
GRANT ALL ON TABLE "public"."WorkerDailyDepartures" TO "service_role";

GRANT ALL ON SEQUENCE "public"."Workers_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."Workers_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."Workers_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."coating_system_abbreviations" TO "anon";
GRANT ALL ON TABLE "public"."coating_system_abbreviations" TO "authenticated";
GRANT ALL ON TABLE "public"."coating_system_abbreviations" TO "service_role";

GRANT ALL ON TABLE "public"."coating_system_steps" TO "anon";
GRANT ALL ON TABLE "public"."coating_system_steps" TO "authenticated";
GRANT ALL ON TABLE "public"."coating_system_steps" TO "service_role";

GRANT ALL ON SEQUENCE "public"."coating_system_steps_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."coating_system_steps_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."coating_system_steps_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."coating_system_variants" TO "anon";
GRANT ALL ON TABLE "public"."coating_system_variants" TO "authenticated";
GRANT ALL ON TABLE "public"."coating_system_variants" TO "service_role";

GRANT ALL ON SEQUENCE "public"."coating_system_variants_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."coating_system_variants_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."coating_system_variants_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."coating_systems" TO "anon";
GRANT ALL ON TABLE "public"."coating_systems" TO "authenticated";
GRANT ALL ON TABLE "public"."coating_systems" TO "service_role";

GRANT ALL ON SEQUENCE "public"."coating_systems_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."coating_systems_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."coating_systems_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."cost_settings" TO "service_role";
GRANT SELECT,UPDATE ON TABLE "public"."cost_settings" TO "authenticated";

GRANT ALL ON TABLE "public"."departments" TO "anon";
GRANT ALL ON TABLE "public"."departments" TO "authenticated";
GRANT ALL ON TABLE "public"."departments" TO "service_role";

GRANT ALL ON SEQUENCE "public"."departments_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."departments_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."departments_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."estimate_items" TO "anon";
GRANT ALL ON TABLE "public"."estimate_items" TO "authenticated";
GRANT ALL ON TABLE "public"."estimate_items" TO "service_role";

GRANT ALL ON SEQUENCE "public"."estimate_items_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."estimate_items_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."estimate_items_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."estimate_sheets" TO "anon";
GRANT ALL ON TABLE "public"."estimate_sheets" TO "authenticated";
GRANT ALL ON TABLE "public"."estimate_sheets" TO "service_role";

GRANT ALL ON TABLE "public"."estimates" TO "anon";
GRANT ALL ON TABLE "public"."estimates" TO "authenticated";
GRANT ALL ON TABLE "public"."estimates" TO "service_role";

GRANT ALL ON SEQUENCE "public"."estimates_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."estimates_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."estimates_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."lineworks_dispatch_token" TO "service_role";

GRANT ALL ON SEQUENCE "public"."notification_outbox_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."notification_outbox_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."notification_outbox_id_seq" TO "service_role";

GRANT ALL ON SEQUENCE "public"."office_staff_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."office_staff_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."office_staff_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."organization_change_logs" TO "anon";
GRANT ALL ON TABLE "public"."organization_change_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."organization_change_logs" TO "service_role";

GRANT ALL ON SEQUENCE "public"."organization_change_logs_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."organization_change_logs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."organization_change_logs_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paid_leave_adjustments" TO "service_role";
GRANT SELECT ON TABLE "public"."paid_leave_adjustments" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."paid_leave_adjustments_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paid_leave_adjustments_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paid_leave_adjustments_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paid_leave_events" TO "service_role";
GRANT SELECT ON TABLE "public"."paid_leave_events" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."paid_leave_events_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paid_leave_events_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paid_leave_events_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paid_leave_grants" TO "service_role";
GRANT SELECT ON TABLE "public"."paid_leave_grants" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."paid_leave_grants_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paid_leave_grants_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paid_leave_grants_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paid_leave_request_steps" TO "service_role";
GRANT SELECT ON TABLE "public"."paid_leave_request_steps" TO "authenticated";

GRANT ALL ON TABLE "public"."paid_leave_requests" TO "service_role";
GRANT SELECT ON TABLE "public"."paid_leave_requests" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."paid_leave_requests_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paid_leave_requests_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paid_leave_requests_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paid_leave_usages" TO "service_role";
GRANT SELECT ON TABLE "public"."paid_leave_usages" TO "authenticated";

GRANT ALL ON TABLE "public"."paint_abbreviations" TO "anon";
GRANT ALL ON TABLE "public"."paint_abbreviations" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_abbreviations" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_abbreviations_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_abbreviations_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_abbreviations_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paint_classification_axes" TO "anon";
GRANT ALL ON TABLE "public"."paint_classification_axes" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_classification_axes" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_classification_axes_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_classification_axes_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_classification_axes_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paint_classification_tags" TO "anon";
GRANT ALL ON TABLE "public"."paint_classification_tags" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_classification_tags" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_classification_tags_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_classification_tags_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_classification_tags_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paint_manufacturers" TO "anon";
GRANT ALL ON TABLE "public"."paint_manufacturers" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_manufacturers" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_manufacturers_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_manufacturers_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_manufacturers_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paint_process_roles" TO "anon";
GRANT ALL ON TABLE "public"."paint_process_roles" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_process_roles" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_process_roles_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_process_roles_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_process_roles_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paint_product_standards" TO "anon";
GRANT ALL ON TABLE "public"."paint_product_standards" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_product_standards" TO "service_role";

GRANT ALL ON TABLE "public"."paint_product_tags" TO "anon";
GRANT ALL ON TABLE "public"."paint_product_tags" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_product_tags" TO "service_role";

GRANT ALL ON TABLE "public"."paint_products" TO "anon";
GRANT ALL ON TABLE "public"."paint_products" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_products" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_products_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_products_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_products_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."paint_standards" TO "anon";
GRANT ALL ON TABLE "public"."paint_standards" TO "authenticated";
GRANT ALL ON TABLE "public"."paint_standards" TO "service_role";

GRANT ALL ON SEQUENCE "public"."paint_standards_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."paint_standards_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."paint_standards_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."password_change_log_reads" TO "anon";
GRANT ALL ON TABLE "public"."password_change_log_reads" TO "authenticated";
GRANT ALL ON TABLE "public"."password_change_log_reads" TO "service_role";

GRANT ALL ON TABLE "public"."password_change_log_state" TO "anon";
GRANT ALL ON TABLE "public"."password_change_log_state" TO "authenticated";
GRANT ALL ON TABLE "public"."password_change_log_state" TO "service_role";

GRANT ALL ON TABLE "public"."password_change_logs" TO "anon";
GRANT ALL ON TABLE "public"."password_change_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."password_change_logs" TO "service_role";

GRANT ALL ON SEQUENCE "public"."password_change_logs_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."password_change_logs_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."password_change_logs_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."project_tasks_directory" TO "service_role";
GRANT SELECT ON TABLE "public"."project_tasks_directory" TO "authenticated";

GRANT ALL ON TABLE "public"."projects_directory" TO "authenticated";
GRANT ALL ON TABLE "public"."projects_directory" TO "service_role";

GRANT ALL ON TABLE "public"."schedule_share" TO "anon";
GRANT ALL ON TABLE "public"."schedule_share" TO "authenticated";
GRANT ALL ON TABLE "public"."schedule_share" TO "service_role";

GRANT ALL ON TABLE "public"."subcontractor_records_directory" TO "authenticated";
GRANT ALL ON TABLE "public"."subcontractor_records_directory" TO "service_role";

GRANT ALL ON TABLE "public"."subcontractors_directory" TO "authenticated";
GRANT ALL ON TABLE "public"."subcontractors_directory" TO "service_role";

GRANT ALL ON TABLE "public"."system_settings" TO "anon";
GRANT ALL ON TABLE "public"."system_settings" TO "authenticated";
GRANT ALL ON TABLE "public"."system_settings" TO "service_role";

GRANT ALL ON TABLE "public"."v_estimate_category_totals" TO "anon";
GRANT ALL ON TABLE "public"."v_estimate_category_totals" TO "authenticated";
GRANT ALL ON TABLE "public"."v_estimate_category_totals" TO "service_role";

GRANT ALL ON TABLE "public"."workers_directory" TO "authenticated";
GRANT ALL ON TABLE "public"."workers_directory" TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";

RESET ALL;
