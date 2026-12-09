-- 下請け会社 マイグレーションC（docs/specs/subcontractors.md §13 残作業2、docs/specs/RELEASES.md §2.1）
--
-- worker が SubcontractorRecords を直接読めるポリシーを撤去し、単価（unit_price）を読めないようにする。
-- worker の画面（職長画面・週報）は、単価を含まないビュー subcontractor_records_directory から読む。
-- 協力業者費の合計は RPC get_project_subcontract_cost が返す。
--
-- 適用の順番:
--   1. 画面の読み取りをビューに切り替えたコードを main に出す。
--   2. 数日あけて、旧版の PWA（直接テーブルを読むもの）が使われなくなってから、このマイグレーションを適用する。
--      旧版の画面のまま適用しても、日報の保存（save_daily_report）はできる。
--      ただし、職長画面の協力業者一覧が空になる。
--
-- 事務・管理者は subcontractor_records_office_all で今までどおり読み書きできる。

DROP POLICY IF EXISTS subcontractor_records_select_worker ON public."SubcontractorRecords";
