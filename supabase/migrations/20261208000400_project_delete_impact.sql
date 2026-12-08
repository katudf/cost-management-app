-- 2026-12-08 現場を削除したときに一緒に消える（または紐付けが外れる）データの件数を返す。
-- 現場の削除画面がこの件数を見せてから、現場名を入力させて delete_project を呼ぶ。
-- delete_project は Assignments / TaskRecords / ProjectTasks を消し、ほかは ON DELETE CASCADE で消える
-- （2026-12-08 に本番の pg_constraint で確認）。見積は消さずに紐付けを外す。
-- 参照が増えたときはここにも足すこと。

CREATE OR REPLACE FUNCTION public.get_project_delete_impact(p_project_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
    'linked_estimates',         (SELECT count(*) FROM public.estimates WHERE project_id = p_project_id)
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_project_delete_impact(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_project_delete_impact(bigint) TO authenticated;

NOTIFY pgrst, 'reload schema';
