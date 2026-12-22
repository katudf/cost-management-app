-- 人工単価を、管理者と事務だけが読める表に移す（docs/roadmap.md P2-2）
--
-- system_settings は作業員・閲覧者も読める（会社名や早出の適用開始日を使うため）。そこに人工単価（hourly_wage）が
-- あると、目標時間 × 人工単価 で見積金額・契約金額を逆算できる。行単位の RLS では列を隠せないので、表を分ける。
--
-- 元の列 system_settings.hourly_wage は、旧版の管理画面（PWA）が読み書きするのでまだ残す。
-- 旧版の画面で変えた値は、トリガーで新しい表に写す。列は 20261227010000 で消す。

CREATE TABLE IF NOT EXISTS public.cost_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  hourly_wage integer NOT NULL CHECK (hourly_wage >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.cost_settings IS '原価の設定（id=1 の固定 1 行）。管理者・事務だけが読める';
COMMENT ON COLUMN public.cost_settings.hourly_wage IS '人工単価（円/時間）';

INSERT INTO public.cost_settings (id, hourly_wage)
  SELECT 1, s.hourly_wage FROM public.system_settings s WHERE s.id = 1
  ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.cost_settings ENABLE ROW LEVEL SECURITY;

-- 書き込みは system_settings と同じく管理者だけ
DROP POLICY IF EXISTS cost_settings_office_select ON public.cost_settings;
CREATE POLICY cost_settings_office_select ON public.cost_settings FOR SELECT TO authenticated
  USING (public.is_office_or_admin());
DROP POLICY IF EXISTS cost_settings_admin_update ON public.cost_settings;
CREATE POLICY cost_settings_admin_update ON public.cost_settings FOR UPDATE TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());

REVOKE ALL ON public.cost_settings FROM anon, authenticated, PUBLIC;
GRANT SELECT, UPDATE ON public.cost_settings TO authenticated;

-- 旧版の画面で人工単価を変えたとき、新しい表にも写す（20261227010000 で列と一緒に消す）
CREATE OR REPLACE FUNCTION public._copy_hourly_wage_to_cost_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.cost_settings SET hourly_wage = NEW.hourly_wage, updated_at = now() WHERE id = 1;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._copy_hourly_wage_to_cost_settings() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS system_settings_copy_hourly_wage ON public.system_settings;
CREATE TRIGGER system_settings_copy_hourly_wage
  AFTER UPDATE OF hourly_wage ON public.system_settings
  FOR EACH ROW
  WHEN (NEW.id = 1 AND NEW.hourly_wage IS DISTINCT FROM OLD.hourly_wage)
  EXECUTE FUNCTION public._copy_hourly_wage_to_cost_settings();

NOTIFY pgrst, 'reload schema';
