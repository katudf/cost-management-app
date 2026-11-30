-- Isolated PostgreSQL fixture for scripts/test-daily-report-hardening-db.py（M3 の前の状態）. No production data or credentials.
-- daily-report-hardening-fixture.sql と M2 の後に読み込み、M3（20261120020000）が書き換える前の RLS と、
-- get_project_ninku_summary（20261112020000）が参照するものを本番と同じ形で用意する。

-- 日報・承認申請の RLS（20260710002406 と同じ。worker は FOR ALL / 全行 SELECT）
ALTER TABLE public."TaskRecords" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."TaskRecords" TO authenticated;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO authenticated;
CREATE POLICY "task_records_staff_all" ON public."TaskRecords"
  FOR ALL TO authenticated
  USING (is_admin() OR current_staff_role() IN ('office', 'worker'))
  WITH CHECK (is_admin() OR current_staff_role() IN ('office', 'worker'));

ALTER TABLE public."OvertimeApprovals" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."OvertimeApprovals" TO authenticated;
CREATE POLICY "overtime_approvals_office_all" ON public."OvertimeApprovals"
  FOR ALL TO authenticated
  USING (is_admin() OR current_staff_role() = 'office')
  WITH CHECK (is_admin() OR current_staff_role() = 'office');
CREATE POLICY "overtime_approvals_select_worker" ON public."OvertimeApprovals"
  FOR SELECT TO authenticated
  USING (current_staff_role() = 'worker');

ALTER TABLE public."WorkAllowanceApprovals" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."WorkAllowanceApprovals" TO authenticated;
CREATE POLICY "work_allowance_approvals_office_all" ON public."WorkAllowanceApprovals"
  FOR ALL TO authenticated
  USING (is_admin() OR current_staff_role() = 'office')
  WITH CHECK (is_admin() OR current_staff_role() = 'office');
CREATE POLICY "work_allowance_approvals_select_worker" ON public."WorkAllowanceApprovals"
  FOR SELECT TO authenticated
  USING (current_staff_role() = 'worker');

-- 消化人工（20261109000000 / 20261112020000）が参照するもの
ALTER TABLE public."Projects" ADD COLUMN assignment_target_ninku integer;
ALTER TABLE public."Workers" ADD COLUMN subcontractor_id bigint;

CREATE TABLE public."Assignments" (
  id bigserial PRIMARY KEY, date date, "workerId" bigint, "projectId" bigint
);
ALTER TABLE public."Assignments" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."Assignments" TO authenticated;
CREATE POLICY "assignments_office_all" ON public."Assignments"
  FOR ALL TO authenticated
  USING (is_admin() OR current_staff_role() = 'office')
  WITH CHECK (is_admin() OR current_staff_role() = 'office');
CREATE POLICY "assignments_select_worker_viewer" ON public."Assignments"
  FOR SELECT TO authenticated
  USING (current_staff_role() IN ('worker', 'viewer'));

-- 現場A に田中・鈴木が 2 日ずつ（鈴木の 2 日目は現場B と半分ずつ）。現場A の目標人工は 10
INSERT INTO public."Assignments" (date, "workerId", "projectId") VALUES
  ('2026-11-02', 1, 1), ('2026-11-03', 1, 1),
  ('2026-11-02', 2, 1), ('2026-11-03', 2, 1), ('2026-11-03', 2, 2);
UPDATE public."Projects" SET assignment_target_ninku = 10 WHERE id = 1;
