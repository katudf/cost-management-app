-- =========================================================
-- 遠方の現場の「実際の出発時間」（docs/specs/early-overtime-travel.md 決定 #5-2）
--
-- 出発の目安（（作業開始可能時刻 または 08:00）− 移動時間 を 15 分単位に切り下げ）は目安にすぎないので、
-- 工事基本設定で現場ごとに実際の出発時間を決められるようにする。
-- - Projects.actual_departure_time: NULL なら目安どおり。入っていれば、早出の承認の基準を目安からこの時刻に替える
-- - 作業員画面が読む projects_directory の末尾に列を足す
-- - _refresh_worker_departure: 承認の基準 = COALESCE(実際の出発時間, 目安)
--   （src/utils/workTimeUtils.ts の departureStandardMinutes と同じ）
-- 既存の日報は、工事基本設定で値を変えたときの「計算し直し」（recalc_project_early_overtime）で直す。
-- =========================================================

ALTER TABLE public."Projects"
  ADD COLUMN IF NOT EXISTS actual_departure_time time;

ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_actual_departure_time_check;
ALTER TABLE public."Projects" ADD CONSTRAINT projects_actual_departure_time_check
  CHECK (actual_departure_time IS NULL OR actual_departure_time < time '08:00');

COMMENT ON COLUMN public."Projects".actual_departure_time IS
  '遠方の現場の実際の出発時間（会社出発）。NULL なら出発の目安どおり。早出の承認の基準にする';

-- ---------------------------------------------------------
-- 作業員画面が読む現場のビュー（20261202000000 版の末尾に 1 列を足す）
-- ---------------------------------------------------------
CREATE OR REPLACE VIEW public.projects_directory AS
  SELECT id, created_at, name, short_name, status, "startDate", "endDate",
         foreman_worker_id, bar_color, display_order, "order", show_on_home,
         assignment_target_ninku, travel_minutes, work_start_allowed_time,
         site_manager_1_worker_id, site_manager_2_worker_id,
         site_manager_3_worker_id, site_manager_4_worker_id,
         actual_departure_time
    FROM public."Projects"
   WHERE public.is_staff() OR public.is_personal_worker();

REVOKE ALL ON public.projects_directory FROM anon, PUBLIC;
GRANT SELECT ON public.projects_directory TO authenticated;

-- ---------------------------------------------------------
-- 出発時間の行の時間を求め直す（20261130000000 版。承認の基準を実際の出発時間に替えられるようにする）
-- ---------------------------------------------------------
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
$function$;

NOTIFY pgrst, 'reload schema';
