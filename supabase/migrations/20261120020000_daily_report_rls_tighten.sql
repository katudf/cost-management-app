-- =========================================================
-- 日報・承認申請・休憩設定・現場の RLS を、作業員の本人と職長の範囲に絞る
-- （docs/specs/daily-report-db-hardening.md M3。DB-1・DB-2・DB-9）
--
-- 【問題】
-- DB-1: TaskRecords と WorkerDailyBreakSettings は worker に FOR ALL を許し、行も絞っていない。
--       作業員の個人アカウントでも、REST で他人の日報・休憩設定を書き換えられる（RPC の本人の固定を素通りする）。
-- DB-2: 作業員が全員分の日報と、残業・作業手当の承認申請（残業理由を含む）を読める。
-- DB-9: 作業員と閲覧者が Projects の全列（受注額・最終金額・消費税・入金・顧客・PDF）を読める。
--
-- 【対処】
-- - TaskRecords: 書き込みは担当者（office 以上）だけ。作業員は「自分の行」と「自分が職長の現場の行」を読むだけ。
--   作業員の書き込みは SECURITY DEFINER の RPC（save_daily_report / delete_worker_project_day）だけになる。
-- - WorkerDailyBreakSettings: 書き込みは担当者だけ。作業員は自分の行を読むだけ。
--   ただし旧画面（PWA のキャッシュ）は休憩設定を直接 upsert するので、自分の行だけ書ける仮のポリシーを残す（M4 で消す）。
-- - OvertimeApprovals / WorkAllowanceApprovals: 作業員が読めるのは自分の申請と、自分が職長の現場の申請だけ。
-- - Projects: 作業員・閲覧者の基表の SELECT を外す。現場の一覧は projects_directory（20261120010000）を読む。
--   作業員画面の消化人工・目標人工（get_project_ninku_summary、SECURITY INVOKER）が基表を読んでいたので、
--   projects_directory に assignment_target_ninku（金額ではない）を足し、関数はビューから読むようにする。
--
-- 【前提】20261120010000（current_worker_name / my_foreman_project_ids / projects_directory / get_task_record_presence）と、
-- それを使う画面（F1）が出ていること。旧画面は配置表の実績が出なくなり、現場一覧が空になる（設計 §6.1）。
--
-- 【巻き戻し】このファイルで作ったポリシーを消し、元のポリシーを作り直す:
--   task_records_staff_all（20260710002406:13-16）、worker_daily_break_settings_staff_all（20260930000000:14-18）、
--   overtime_approvals_select_worker / work_allowance_approvals_select_worker（20260710002406:61-64, 71-74）、
--   projects_select_worker_viewer（20260710002254:9-11）。
--   get_project_ninku_summary は 20261112020000 の定義に戻す（ビューの列は残してよい）。
-- =========================================================

-- ---------- TaskRecords ----------
DROP POLICY IF EXISTS "task_records_staff_all" ON public."TaskRecords";

DROP POLICY IF EXISTS "task_records_office_all" ON public."TaskRecords";
CREATE POLICY "task_records_office_all" ON public."TaskRecords"
  FOR ALL TO authenticated
  USING (is_admin() OR current_staff_role() = 'office')
  WITH CHECK (is_admin() OR current_staff_role() = 'office');

-- 作業員は読むだけ。自分の行と、自分が職長の現場の行（職長の進捗確認・作業手当の時間）
-- 関数は (SELECT ...) で囲んで 1 回だけ評価させる（全件読みで行ごとに呼ばないため）
DROP POLICY IF EXISTS "task_records_select_worker" ON public."TaskRecords";
CREATE POLICY "task_records_select_worker" ON public."TaskRecords"
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_personal_worker())
    AND (
      btrim(worker_name) = (SELECT public.current_worker_name())
      OR project_id = ANY ((SELECT public.my_foreman_project_ids())::bigint[])
    )
  );

-- ---------- WorkerDailyBreakSettings ----------
DROP POLICY IF EXISTS "worker_daily_break_settings_staff_all" ON public."WorkerDailyBreakSettings";

DROP POLICY IF EXISTS "worker_daily_break_settings_office_all" ON public."WorkerDailyBreakSettings";
CREATE POLICY "worker_daily_break_settings_office_all" ON public."WorkerDailyBreakSettings"
  FOR ALL TO authenticated
  USING (is_admin() OR current_staff_role() = 'office')
  WITH CHECK (is_admin() OR current_staff_role() = 'office');

DROP POLICY IF EXISTS "worker_daily_break_settings_select_own" ON public."WorkerDailyBreakSettings";
CREATE POLICY "worker_daily_break_settings_select_own" ON public."WorkerDailyBreakSettings"
  FOR SELECT TO authenticated
  USING ((SELECT public.is_personal_worker())
         AND btrim(worker_name) = (SELECT public.current_worker_name()));

-- 仮: 旧画面の直接 upsert のため、本人の行だけ書けるようにしておく（M4 で消す）
DROP POLICY IF EXISTS "worker_daily_break_settings_insert_own_tmp" ON public."WorkerDailyBreakSettings";
CREATE POLICY "worker_daily_break_settings_insert_own_tmp" ON public."WorkerDailyBreakSettings"
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_personal_worker())
              AND btrim(worker_name) = (SELECT public.current_worker_name()));

DROP POLICY IF EXISTS "worker_daily_break_settings_update_own_tmp" ON public."WorkerDailyBreakSettings";
CREATE POLICY "worker_daily_break_settings_update_own_tmp" ON public."WorkerDailyBreakSettings"
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_personal_worker())
         AND btrim(worker_name) = (SELECT public.current_worker_name()))
  WITH CHECK ((SELECT public.is_personal_worker())
              AND btrim(worker_name) = (SELECT public.current_worker_name()));

-- ---------- 承認申請 ----------
DROP POLICY IF EXISTS "overtime_approvals_select_worker" ON public."OvertimeApprovals";
CREATE POLICY "overtime_approvals_select_worker" ON public."OvertimeApprovals"
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_personal_worker())
    AND (
      btrim(worker_name) = (SELECT public.current_worker_name())
      OR project_id = ANY ((SELECT public.my_foreman_project_ids())::bigint[])
    )
  );

DROP POLICY IF EXISTS "work_allowance_approvals_select_worker" ON public."WorkAllowanceApprovals";
CREATE POLICY "work_allowance_approvals_select_worker" ON public."WorkAllowanceApprovals"
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_personal_worker())
    AND (
      btrim(worker_name) = (SELECT public.current_worker_name())
      OR project_id = ANY ((SELECT public.my_foreman_project_ids())::bigint[])
    )
  );

-- ---------- Projects ----------
-- 現場の名簿ビューに目標人工を足す（金額ではない。作業員画面の消化人工・目標人工の表示に使う）。
-- CREATE OR REPLACE VIEW は列を末尾に足すことしかできないので、20261120010000 の列の並びのまま末尾に足す
CREATE OR REPLACE VIEW public.projects_directory AS
  SELECT id, created_at, name, short_name, status, "startDate", "endDate",
         foreman_worker_id, bar_color, display_order, "order", show_on_home,
         assignment_target_ninku
    FROM public."Projects"
   WHERE public.is_staff() OR public.is_personal_worker();

REVOKE ALL ON public.projects_directory FROM anon, PUBLIC;
GRANT SELECT ON public.projects_directory TO authenticated;

-- 消化人工・目標人工（20261112020000 版から、現場の読み先だけを projects_directory に変更）。
-- SECURITY INVOKER のままなので、作業員は基表を読めなくなる。担当者・閲覧者・作業員とも、ビューで同じ現場が見える
CREATE OR REPLACE FUNCTION public.get_project_ninku_summary(p_as_of date, p_project_ids bigint[] DEFAULT NULL)
RETURNS TABLE (project_id bigint, consumed_ninku numeric, target_ninku integer)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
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

REVOKE EXECUTE ON FUNCTION public.get_project_ninku_summary(date, bigint[]) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_project_ninku_summary(date, bigint[]) TO authenticated;

-- 作業員・閲覧者は基表を読めなくする（現場の一覧は projects_directory を読む）
DROP POLICY IF EXISTS "projects_select_worker_viewer" ON public."Projects";

NOTIFY pgrst, 'reload schema';
