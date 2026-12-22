-- 作業員・閲覧者も読める system_settings から人工単価の列を消す（docs/roadmap.md P2-2）
--
-- 適用の順番:
--   1. 20261227000000 を適用し、cost_settings を読み書きする画面を main に出す。
--   2. 数日あけて、旧版の PWA が使われなくなってから、このマイグレーションを適用する。
--      旧版の管理画面のまま適用すると、人工単価を読めずに既定値（3,500 円）で損益を出し、設定の保存もできない。
--
-- 値は cost_settings にある。戻すときは列を作り直して cost_settings から写す。

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cost_settings WHERE id = 1) THEN
    RAISE EXCEPTION 'cost_settings に人工単価がありません。先に 20261227000000 を確認してください。';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS system_settings_copy_hourly_wage ON public.system_settings;
DROP FUNCTION IF EXISTS public._copy_hourly_wage_to_cost_settings();
ALTER TABLE public.system_settings DROP COLUMN IF EXISTS hourly_wage;

NOTIFY pgrst, 'reload schema';
