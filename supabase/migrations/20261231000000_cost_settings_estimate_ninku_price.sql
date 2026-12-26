-- =========================================================
-- 見積の「かけられる人工」に使う、1 人工あたりの単価（docs/specs/estimate-material-cost.md）
--
-- 工事の目標時間と予測損益に使う hourly_wage（円/時間）とは別に持つ。ここを変えても工事の数字は変わらない。
-- NULL のあいだは hourly_wage で計算する。権限は cost_settings のまま（読むのは管理者・事務、書くのは管理者）
-- =========================================================

ALTER TABLE public.cost_settings
  ADD COLUMN IF NOT EXISTS estimate_ninku_price integer CHECK (estimate_ninku_price > 0);
COMMENT ON COLUMN public.cost_settings.estimate_ninku_price IS '見積の「かけられる人工」に使う 1 人工あたりの単価（円）。NULL なら hourly_wage で計算する';

NOTIFY pgrst, 'reload schema';
