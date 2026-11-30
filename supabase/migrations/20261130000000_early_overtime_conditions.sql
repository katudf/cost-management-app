-- =========================================================
-- 早出の条件（遠方現場の出発時間・現場環境の作業開始可能時刻）と、条件外の早出の承認
-- （docs/specs/early-overtime-travel.md）
--
-- 【問題】
-- 早出は「08:00 より前の分はすべて承認不要」になっている（20261105040000）。
-- 実際は、遠方の現場（Google マップの移動時間）と現場環境（早朝からの作業）の条件の内側だけが承認不要。
--
-- 【対処】
-- - Projects に現場の住所・距離・片道の移動時間・作業開始可能時刻を足す。
-- - system_settings に適用開始日（early_rule_start_date）を足す。NULL の間は今の扱いのまま。
-- - TaskRecords.early_overtime_hours の意味を「承認不要の早出」に変え、承認が要る早出を early_unapproved_hours に入れる。
--   承認が要る時間外は「時間外 − 承認不要の早出」のままなので、条件外の早出は自然に承認対象に入る。
-- - 会社を出た時刻を WorkerDailyDepartures（作業員×日付で 1 行）に持ち、移動時間と、そのうちの早出を DB で求める。
-- - 承認申請には承認が要る早出の内訳（requested_early_hours）も入れる。
-- - 管理画面から出発時間を直す save_worker_departure と、現場の条件を変えたあとの計算し直し recalc_project_early_overtime。
--
-- 【巻き戻し】save_daily_report を 20261120030000 の定義で作り直し、トリガー関数を 20261105040000 の定義に戻す。
--   追加した列・テーブル・関数は残っても旧画面の動きは変わらない（適用開始日を NULL に戻せば今の扱い）。
-- =========================================================

-- ---------------------------------------------------------
-- 列とテーブル
-- ---------------------------------------------------------
ALTER TABLE public."Projects"
  ADD COLUMN IF NOT EXISTS site_address text,
  ADD COLUMN IF NOT EXISTS site_distance_km numeric,
  ADD COLUMN IF NOT EXISTS travel_minutes integer,
  ADD COLUMN IF NOT EXISTS work_start_allowed_time time;

ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_site_distance_km_check;
ALTER TABLE public."Projects" ADD CONSTRAINT projects_site_distance_km_check
  CHECK (site_distance_km IS NULL OR site_distance_km >= 0);
ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_travel_minutes_check;
ALTER TABLE public."Projects" ADD CONSTRAINT projects_travel_minutes_check
  CHECK (travel_minutes IS NULL OR travel_minutes BETWEEN 1 AND 600);
ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_work_start_allowed_time_check;
ALTER TABLE public."Projects" ADD CONSTRAINT projects_work_start_allowed_time_check
  CHECK (work_start_allowed_time IS NULL OR work_start_allowed_time < time '08:00');

COMMENT ON COLUMN public."Projects".site_address IS '現場の住所（Google マップの経路リンク用）';
COMMENT ON COLUMN public."Projects".site_distance_km IS '会社から現場までの距離（km）。記録用';
COMMENT ON COLUMN public."Projects".travel_minutes IS '会社から現場までの片道の移動時間（分）。NULL でなければ遠方の現場';
COMMENT ON COLUMN public."Projects".work_start_allowed_time IS '現場での作業開始可能時刻（08:00 より前）。NULL でなければ現場環境の早出あり';

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS early_rule_start_date date;
COMMENT ON COLUMN public.system_settings.early_rule_start_date
  IS '早出の新しいルールの適用開始日。NULL の間は 08:00 より前の分をすべて承認不要の早出とする';

ALTER TABLE public."TaskRecords"
  ADD COLUMN IF NOT EXISTS early_unapproved_hours numeric NOT NULL DEFAULT 0;
COMMENT ON COLUMN public."TaskRecords".early_overtime_hours
  IS '承認不要の早出（時間）。適用開始日以降は、作業開始可能時刻から 08:00 までの分だけ。DB のトリガーが求める';
COMMENT ON COLUMN public."TaskRecords".early_unapproved_hours
  IS '承認が要る早出（時間）。08:00 より前の分のうち承認不要に入らなかった分。DB のトリガーが求める';

ALTER TABLE public."OvertimeApprovals"
  ADD COLUMN IF NOT EXISTS requested_early_hours numeric NOT NULL DEFAULT 0;
COMMENT ON COLUMN public."OvertimeApprovals".requested_early_hours
  IS 'requested_hours のうち、承認が要る早出（作業・移動）の時間。残りが終業後の残業';

CREATE TABLE IF NOT EXISTS public."WorkerDailyDepartures" (
  worker_name text NOT NULL,
  date date NOT NULL,
  project_id bigint NOT NULL REFERENCES public."Projects"(id) ON DELETE CASCADE,
  departure_time time NOT NULL,
  travel_hours numeric NOT NULL DEFAULT 0,
  early_ok_hours numeric NOT NULL DEFAULT 0,
  early_unapproved_hours numeric NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (worker_name, date)
);
CREATE INDEX IF NOT EXISTS worker_daily_departures_project_date_idx
  ON public."WorkerDailyDepartures" (project_id, date);
COMMENT ON TABLE public."WorkerDailyDepartures"
  IS '会社を出た時刻（遠方の現場の早出）。作業員×日付で 1 行。時間の列は DB が求める。書き込みは save_daily_report / save_worker_departure だけ';

ALTER TABLE public."WorkerDailyDepartures" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."WorkerDailyDepartures" FROM anon, PUBLIC;
GRANT SELECT ON public."WorkerDailyDepartures" TO authenticated;

DROP POLICY IF EXISTS "worker_daily_departures_office_select" ON public."WorkerDailyDepartures";
CREATE POLICY "worker_daily_departures_office_select" ON public."WorkerDailyDepartures"
  FOR SELECT TO authenticated
  USING (is_admin() OR current_staff_role() = 'office');

DROP POLICY IF EXISTS "worker_daily_departures_select_own" ON public."WorkerDailyDepartures";
CREATE POLICY "worker_daily_departures_select_own" ON public."WorkerDailyDepartures"
  FOR SELECT TO authenticated
  USING ((SELECT public.is_personal_worker())
         AND btrim(worker_name) = (SELECT public.current_worker_name()));

-- 作業員画面は現場の一覧を projects_directory から読む（20261120020000）。
-- 出発の目安と早出の判定に使う 2 列を末尾に足す（住所・距離は作業員画面では使わないので出さない）
CREATE OR REPLACE VIEW public.projects_directory AS
  SELECT id, created_at, name, short_name, status, "startDate", "endDate",
         foreman_worker_id, bar_color, display_order, "order", show_on_home,
         assignment_target_ninku, travel_minutes, work_start_allowed_time
    FROM public."Projects"
   WHERE public.is_staff() OR public.is_personal_worker();

REVOKE ALL ON public.projects_directory FROM anon, PUBLIC;
GRANT SELECT ON public.projects_directory TO authenticated;

-- ---------------------------------------------------------
-- 内部の補助関数
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._time_minutes(p_time time)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT EXTRACT(EPOCH FROM p_time)::numeric / 60;
$function$;

CREATE OR REPLACE FUNCTION public._early_rule_start_date()
RETURNS date
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT early_rule_start_date FROM public.system_settings WHERE id = 1;
$function$;

-- その日付に新しいルールを使うか
CREATE OR REPLACE FUNCTION public._early_rule_active(p_date date)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT p_date IS NOT NULL AND COALESCE(p_date >= public._early_rule_start_date(), false);
$function$;

-- 作業の早出を「承認不要」と「承認が要る」に分ける
CREATE OR REPLACE FUNCTION public._calc_early_split(
  p_start time, p_end time, p_overtime numeric, p_date date, p_project_id bigint,
  OUT early_ok numeric, OUT early_unapproved numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

-- SECURITY DEFINER: 管理画面からの直接の INSERT・UPDATE（authenticated）でも、EXECUTE を外した _calc_early_split を呼べるようにする
CREATE OR REPLACE FUNCTION public._task_records_set_early_overtime()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_split record;
BEGIN
  SELECT * INTO v_split
    FROM public._calc_early_split(NEW.start_time, NEW.end_time, NEW.overtime_hours, NEW.date, NEW.project_id);
  NEW.early_overtime_hours := v_split.early_ok;
  NEW.early_unapproved_hours := v_split.early_unapproved;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS task_records_set_early_overtime ON public."TaskRecords";
CREATE TRIGGER task_records_set_early_overtime
  BEFORE INSERT OR UPDATE OF start_time, end_time, overtime_hours, early_overtime_hours,
                             early_unapproved_hours, date, project_id
  ON public."TaskRecords"
  FOR EACH ROW
  EXECUTE FUNCTION public._task_records_set_early_overtime();

-- 休憩（10:00・12:00・15:00 から。長さは休憩設定か季節の標準）と、分の範囲 [p_from, p_to) の重なり（分）
-- 季節は 2026-11-01 以降の就業規則（12〜2 月が冬季）。src/utils/workTimeUtils.ts の SEASON_RULES と合わせる
CREATE OR REPLACE FUNCTION public._break_overlap_minutes(p_worker text, p_date date, p_from numeric, p_to numeric)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

-- 出発時間の行の時間（移動・承認不要の早出・承認が要る早出）を求め直す。版（updated_at）は進めない
CREATE OR REPLACE FUNCTION public._refresh_worker_departure(p_worker text, p_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_row public."WorkerDailyDepartures";
  v_first time;
  v_dep numeric;
  v_first_min numeric;
  v_early_end numeric;
  v_travel_minutes integer;
  v_allowed time;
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
        SELECT travel_minutes, work_start_allowed_time INTO v_travel_minutes, v_allowed
          FROM public."Projects" WHERE id = v_row.project_id;
        IF v_travel_minutes IS NULL THEN
          v_unapproved := v_early;  -- 遠方の設定が無い現場への出発は、すべて承認が要る
        ELSE
          -- 出発の目安 = （作業開始可能時刻、なければ 08:00）− 移動時間 を 15 分単位に切り下げた時刻。
          -- 作業員画面の時刻は 15 分刻みなので、目安もそろえる（例: 08:00 − 95 分 = 06:25 → 06:15）。
          -- 目安より前の分が承認対象。src/utils/workTimeUtils.ts の departureTargetMinutes と同じ
          v_target := floor((COALESCE(public._time_minutes(v_allowed), 480) - v_travel_minutes) / 15) * 15;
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
$function$;

-- 承認が要る時間外の合計（作業の「時間外 − 承認不要の早出」＋ 移動のうち承認が要る早出）
CREATE OR REPLACE FUNCTION public._late_overtime_total(p_project_id bigint, p_worker_name text, p_date date)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT round(
    COALESCE((SELECT SUM(GREATEST(COALESCE(overtime_hours, 0) - COALESCE(early_overtime_hours, 0), 0))
                FROM public."TaskRecords"
               WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
    + COALESCE((SELECT early_unapproved_hours FROM public."WorkerDailyDepartures"
                 WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
  , 2);
$function$;

-- そのうち、承認が要る早出（作業・移動）
CREATE OR REPLACE FUNCTION public._unapproved_early_total(p_project_id bigint, p_worker_name text, p_date date)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT round(
    COALESCE((SELECT SUM(COALESCE(early_unapproved_hours, 0)) FROM public."TaskRecords"
               WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
    + COALESCE((SELECT early_unapproved_hours FROM public."WorkerDailyDepartures"
                 WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date), 0)
  , 2);
$function$;

-- 承認申請を保存済みの日報から同期し、早出の内訳も入れる
CREATE OR REPLACE FUNCTION public._sync_overtime_approval_from_records(
  p_project_id bigint, p_worker_name text, p_date date, p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

-- 出発時間の保存（共通）。p_departure_time が NULL なら消す。旧い行の現場を返す
CREATE OR REPLACE FUNCTION public._put_worker_departure(
  p_worker text, p_date date, p_project_id bigint, p_departure_time time
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

-- 日報の行が変わったら（管理画面の直接の修正・削除を含む）、その作業員・日付の出発時間の行を求め直す。
-- 現場①での作業開始（いちばん早い開始時刻）が変わると、移動時間も変わるため
CREATE OR REPLACE FUNCTION public._task_records_refresh_departure()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

DROP TRIGGER IF EXISTS task_records_refresh_departure ON public."TaskRecords";
CREATE TRIGGER task_records_refresh_departure
  AFTER INSERT OR DELETE OR UPDATE OF start_time, date, worker_name, project_id
  ON public."TaskRecords"
  FOR EACH ROW
  EXECUTE FUNCTION public._task_records_refresh_departure();

REVOKE EXECUTE ON FUNCTION public._early_rule_start_date() FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._early_rule_active(date) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._calc_early_split(time, time, numeric, date, bigint) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._break_overlap_minutes(text, date, numeric, numeric) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._refresh_worker_departure(text, date) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._late_overtime_total(bigint, text, date) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._unapproved_early_total(bigint, text, date) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._sync_overtime_approval_from_records(bigint, text, date, text) FROM anon, PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public._put_worker_departure(text, date, bigint, time) FROM anon, PUBLIC, authenticated;

-- ---------------------------------------------------------
-- 日報の保存（20261120030000 版に、出発時間 departure と、承認申請の早出の内訳を追加）
--   departure : { "project_id": 現場①, "departure_time": "HH:MM" | null, "expected_updated_at": 画面が読んだ版 | null }
--               キーが無ければ出発時間に触れない（旧画面）。null か departure_time が空なら、この現場の出発時間を消す。
--               適用開始日より前の日は何もしない。
-- 戻り値に departure（保存後の行。無ければ null）を足した。
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_daily_report(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

REVOKE EXECUTE ON FUNCTION public.save_daily_report(jsonb) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_daily_report(jsonb) TO authenticated;

-- ---------------------------------------------------------
-- その日のその現場の日報をまとめて消す（20261107020000 版に、その現場への出発時間も消す処理を追加）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_worker_project_day(
  p_project_id bigint, p_worker_name text, p_date date
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;
REVOKE EXECUTE ON FUNCTION public.delete_worker_project_day(bigint, text, date) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_worker_project_day(bigint, text, date) TO authenticated;

-- ---------------------------------------------------------
-- 管理画面（事務）から出発時間を直す
--   p_expected_updated_at: 画面が読んだ版（読んだときに行が無ければ NULL）。違えば PT409
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_worker_departure(
  p_worker_name text,
  p_date date,
  p_project_id bigint,
  p_departure_time time,
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

REVOKE EXECUTE ON FUNCTION public.save_worker_departure(text, date, bigint, time, timestamptz) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_worker_departure(text, date, bigint, time, timestamptz) TO authenticated;

-- ---------------------------------------------------------
-- 現場の早出の条件を変えたあとの計算し直し（決定 #20）
--   p_from_date から（適用開始日より前は対象外）、その現場の日報と、その現場への出発時間を計算し直す。
--   承認待ちの申請は時間を直し、不要になったものは取り下げる。承認済みの申請は変えない。
--   p_dry_run = true なら、件数だけ返して何も変えない。
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recalc_project_early_overtime(
  p_project_id bigint,
  p_from_date date,
  p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
$function$;

REVOKE EXECUTE ON FUNCTION public.recalc_project_early_overtime(bigint, date, boolean) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.recalc_project_early_overtime(bigint, date, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
