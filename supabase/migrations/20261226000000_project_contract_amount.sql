-- 現場の契約金額と、作業員向けの工種ビュー（docs/roadmap.md P2-2）
--
-- 1. Projects.contract_amount（税抜・円）。粗利 = 契約金額 − 原価 に使う。
--    読めるのは管理者と事務だけ（2026-12-22 決定）。Projects の基表は projects_office_all により管理者・事務しか読めず、
--    作業員・閲覧者が読む projects_directory は列を並べて定義しているので、この列は出ない。
--    古い estimatedAmount / finalAmount / taxAmount は使っていない（値も入っていない）ので、意味の決まった新しい列にする。
-- 2. project_tasks_directory。作業員は ProjectTasks を直接読めるが、作業項目ごとの見積金額（estimated_amount）を
--    足すと契約金額がほぼ分かる。金額を除いたビューを用意し、作業員画面の読み取りを切り替える。
--    基表の worker 用ポリシーの撤去は 20261226010000（画面を公開し、旧版の PWA が使われなくなってから適用する）。

ALTER TABLE public."Projects"
  ADD COLUMN IF NOT EXISTS contract_amount bigint;

ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_contract_amount_check;
ALTER TABLE public."Projects"
  ADD CONSTRAINT projects_contract_amount_check CHECK (contract_amount IS NULL OR contract_amount >= 0);

COMMENT ON COLUMN public."Projects".contract_amount IS
  '契約金額（税抜・円）。NULL は未入力。管理者・事務だけが読める。projects_directory に足さないこと';

CREATE OR REPLACE VIEW public.project_tasks_directory AS
  SELECT id, created_at, "projectId", name, "order", status, target_hours, progress_percentage, "startDate", "endDate"
    FROM public."ProjectTasks"
   WHERE public.current_staff_role() = 'worker' OR public.is_office_or_admin();

COMMENT ON VIEW public.project_tasks_directory IS
  '工種（作業項目）の一覧。見積金額（estimated_amount）を含まない。作業員画面はこちらを読む';

REVOKE ALL ON public.project_tasks_directory FROM anon, authenticated, PUBLIC;
GRANT SELECT ON public.project_tasks_directory TO authenticated;

NOTIFY pgrst, 'reload schema';
