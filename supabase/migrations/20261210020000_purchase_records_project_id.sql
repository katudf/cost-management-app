-- =========================================================
-- 購買台帳（PurchaseRecords）を現場（Projects）に紐付ける（docs/roadmap.md P1-8）
--
-- - PurchaseRecords.project_id: Projects への外部キー。NULL 可（紐付け不明の行・過去の現場の行を残すため）
--   現場を消しても仕入の記録は消さず、紐付けだけを外す（ON DELETE SET NULL。見積 estimates.project_id と同じ考え方）。
--   工事名の文字列 project_name はそのまま残す（CSV の原文。紐付けが外れても何の仕入か分かるように）
-- - 既存の行は project_name を Projects.name と照合して埋める。比べるときは
--   NFKC 正規化（全角英数・全角スペースを半角に）→ 空白をすべて除く → 小文字 にそろえ、
--   そろえた名前がちょうど 1 つの現場に当たる行だけを埋める（同じ名前の現場が 2 つ以上あれば埋めない）。
--   画面側の照合（src/utils/purchaseLedgerUtils.js の normalizeProjectNameForMatch）と同じ規則。
--   すでに project_id が入っている行は触らないので、流し直しても結果は変わらない。
-- - RLS: PurchaseRecords の方針（purchase_records_office_all: admin / office だけ）は行単位なので、列を足すだけで変えない
-- - get_project_delete_impact: 現場を消すと紐付けが外れる仕入の件数を返す（20261208000400 版に 1 項目を足す）
-- =========================================================

ALTER TABLE public."PurchaseRecords"
  ADD COLUMN IF NOT EXISTS project_id bigint;

ALTER TABLE public."PurchaseRecords" DROP CONSTRAINT IF EXISTS "PurchaseRecords_project_id_fkey";
ALTER TABLE public."PurchaseRecords" ADD CONSTRAINT "PurchaseRecords_project_id_fkey"
  FOREIGN KEY (project_id) REFERENCES public."Projects"(id) ON DELETE SET NULL;

COMMENT ON COLUMN public."PurchaseRecords".project_id IS
  '現場（Projects.id）への紐付け。NULL は未紐付け。現場を消すと NULL に戻る（工事名 project_name は残る）';

CREATE INDEX IF NOT EXISTS idx_purchase_records_project_id
  ON public."PurchaseRecords"(project_id);

-- ---------------------------------------------------------
-- 既存の行を工事名で埋める（そろえた名前が一意に一致するものだけ）
-- ---------------------------------------------------------
WITH project_keys AS (
  SELECT id,
         lower(regexp_replace(normalize(name, NFKC), '\s+', '', 'g')) AS name_key
    FROM public."Projects"
   WHERE name IS NOT NULL
),
unique_keys AS (
  SELECT name_key, min(id) AS project_id
    FROM project_keys
   WHERE name_key <> ''
   GROUP BY name_key
  HAVING count(*) = 1
)
UPDATE public."PurchaseRecords" pr
   SET project_id = u.project_id
  FROM unique_keys u
 WHERE pr.project_id IS NULL
   AND pr.project_name IS NOT NULL
   AND lower(regexp_replace(normalize(pr.project_name, NFKC), '\s+', '', 'g')) = u.name_key;

-- ---------------------------------------------------------
-- 現場の削除画面に出す件数（20261208000400 版の末尾に linked_purchase_records を足す）
-- ---------------------------------------------------------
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
    'linked_estimates',         (SELECT count(*) FROM public.estimates WHERE project_id = p_project_id),
    'linked_purchase_records',  (SELECT count(*) FROM public."PurchaseRecords" WHERE project_id = p_project_id)
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_project_delete_impact(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_project_delete_impact(bigint) TO authenticated;

NOTIFY pgrst, 'reload schema';
