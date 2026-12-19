-- =========================================================
-- 従業員に「日報を出さない」印を足す
--
-- 役員など日報を付けない人が「従業員別 日報出力」の一覧に出て、全選択のたびに外す手間がかかるため。
-- 印の付いた人は、日報出力の一覧（全選択の対象）と日報の未提出者一覧に出さない。
-- 既存の行はすべて false（今までどおり出す）。
-- =========================================================

ALTER TABLE public."Workers"
  ADD COLUMN IF NOT EXISTS exclude_from_daily_report boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public."Workers".exclude_from_daily_report IS
  '日報を出さない人（役員など）。true なら日報出力の一覧と日報の未提出者一覧に出さない';
