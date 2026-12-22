-- 作業員が ProjectTasks を直接読めるポリシーを撤去し、作業項目ごとの見積金額を読めないようにする（docs/roadmap.md P2-2）
--
-- 適用の順番:
--   1. 20261226000000 を適用し、作業員画面の読み取りを project_tasks_directory に切り替えたコードを main に出す。
--   2. 数日あけて、旧版の PWA（ProjectTasks を直接読むもの）が使われなくなってから、このマイグレーションを適用する。
--      旧版の画面のまま適用すると、現場を選んでも作業項目が出ず、日報を入力できない。
--
-- 事務・管理者は project_tasks_office_all で今までどおり読み書きできる。
-- 日報の保存・作業項目の追加は SECURITY DEFINER の RPC が行うので影響しない。

DROP POLICY IF EXISTS project_tasks_select_worker ON public."ProjectTasks";
