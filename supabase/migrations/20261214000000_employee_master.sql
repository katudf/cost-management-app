-- =========================================================
-- 社員マスタの整理（設計: docs/specs/employee-master.md）
--
-- 1. Workers を社員マスタにする。雇用区分・週の所定労働日数/時間・有給の対象・休職中を足す
-- 2. office_staff.worker_id で「この担当者はどの社員か」をつなぐ（表は 1 つに作り直さない）
-- 3. ログインしている人の社員 ID を返す current_employee_id()
--
-- 既存の動き（ロール判定・見積・日報・配置表）は変えない。列を足すだけで、既存の行の値は変えない。
-- 「自社の社員は雇用区分が必須」の制約は、本番で全員の雇用区分を入れ終えてから別のマイグレーションで足す（設計書 §5）。
-- =========================================================

-- ---------- 1. Workers の列 ----------
ALTER TABLE public."Workers"
  ADD COLUMN IF NOT EXISTS employment_type     text,
  ADD COLUMN IF NOT EXISTS weekly_work_days    numeric(2,1),
  ADD COLUMN IF NOT EXISTS weekly_work_hours   numeric(4,1),
  ADD COLUMN IF NOT EXISTS paid_leave_eligible boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS on_leave_of_absence boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public."Workers".employment_type IS
  '雇用区分: regular（正社員）/ part_time（パート・アルバイト）/ officer（役員）。下請けの作業員は NULL。src/utils/constants.js の EMPLOYMENT_TYPE と同じ値';
COMMENT ON COLUMN public."Workers".weekly_work_days IS '週の所定労働日数（有給の比例付与に使う）';
COMMENT ON COLUMN public."Workers".weekly_work_hours IS '週の所定労働時間（30 時間以上なら正社員と同じ付与）';
COMMENT ON COLUMN public."Workers".paid_leave_eligible IS '有給の対象か。役員は画面で既定 false にする（会社の決まりで付与するなら true）';
COMMENT ON COLUMN public."Workers".on_leave_of_absence IS '休職中（育休・私傷病などを含む）。有給の付与の案に印を出すためだけに使う';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workers_employment_type_check') THEN
    ALTER TABLE public."Workers" ADD CONSTRAINT workers_employment_type_check
      CHECK (employment_type IS NULL OR employment_type IN ('regular', 'part_time', 'officer'));
  END IF;
  -- 下請けの作業員は自社の社員ではないので、雇用区分を持たない
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workers_employment_type_subcontractor_check') THEN
    ALTER TABLE public."Workers" ADD CONSTRAINT workers_employment_type_subcontractor_check
      CHECK (subcontractor_id IS NULL OR employment_type IS NULL);
  END IF;
  -- パートは比例付与の計算に週の所定労働日数が要る
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workers_part_time_weekly_days_check') THEN
    ALTER TABLE public."Workers" ADD CONSTRAINT workers_part_time_weekly_days_check
      CHECK (employment_type IS DISTINCT FROM 'part_time' OR weekly_work_days IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workers_weekly_work_days_range_check') THEN
    ALTER TABLE public."Workers" ADD CONSTRAINT workers_weekly_work_days_range_check
      CHECK (weekly_work_days IS NULL OR (weekly_work_days > 0 AND weekly_work_days <= 7));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workers_weekly_work_hours_range_check') THEN
    ALTER TABLE public."Workers" ADD CONSTRAINT workers_weekly_work_hours_range_check
      CHECK (weekly_work_hours IS NULL OR (weekly_work_hours > 0 AND weekly_work_hours <= 168));
  END IF;
END $$;

-- ---------- 2. office_staff.worker_id ----------
ALTER TABLE public.office_staff
  ADD COLUMN IF NOT EXISTS worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.office_staff.worker_id IS
  'この担当者がどの社員（Workers）か。共有アカウント（role=worker）と管理用アカウント（system_admin）は NULL';

-- 1 人の社員につながる担当者は 1 行まで
CREATE UNIQUE INDEX IF NOT EXISTS office_staff_worker_id_key
  ON public.office_staff (worker_id) WHERE worker_id IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'office_staff_worker_id_role_check') THEN
    ALTER TABLE public.office_staff ADD CONSTRAINT office_staff_worker_id_role_check
      CHECK (worker_id IS NULL OR role IS NULL OR role NOT IN ('worker', 'system_admin'));
  END IF;
END $$;

-- worker_id を変えられるのは管理者（admin / system_admin）だけ。
-- current_employee_id() はこの列で「誰としてログインしているか」を決め、組織表・有給の承認者の判定に使う。
-- 事務が自分の行を上長の社員につなぐと、上長として承認できてしまうため、role・auth_user_id と同じ扱いにする
-- （本人の行の UPDATE は RLS で許されているので、ここで止める）。
-- 下請けの作業員と、別のログインに結びついた作業員にはつながせない。担当者兼作業員は同じログインの作業員にだけつなぐ。
-- 担当者のログインを別のログインに付け替えたら、つないだ社員を外す。
CREATE OR REPLACE FUNCTION public.protect_office_staff_worker_id()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_login_worker_id bigint;
BEGIN
  -- 社員の削除に伴う外部キーの ON DELETE SET NULL は通す（事務も社員を削除できるため）
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 AND NEW.worker_id IS NULL THEN
    RETURN NEW;
  END IF;
  -- 担当者のログインを別のログインに付け替えたら、つないだ社員を外す（行を別の人に使い回したときに前の社員として判定させない）。
  -- ログインのなかった担当者に初めてログインを発行したとき（OLD が NULL）は、同じ人なので外さない。
  IF TG_OP = 'UPDATE'
     AND NEW.worker_id IS NOT DISTINCT FROM OLD.worker_id
     AND OLD.auth_user_id IS NOT NULL
     AND NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    NEW.worker_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.worker_id IS NOT DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.worker_id END) THEN
    RETURN NEW;
  END IF;
  -- ログインしていない接続（DB を直接操作する管理作業・service_role）は通す。anon は RLS で office_staff を書けない
  IF coalesce(current_setting('app.bypass_staff_protect_trigger', true), 'off') <> 'on'
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin() THEN
    RAISE EXCEPTION '担当者と社員のつなぎ替えは管理者だけができます。';
  END IF;
  IF NEW.worker_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM "Workers" w WHERE w.id = NEW.worker_id AND w.subcontractor_id IS NOT NULL) THEN
    RAISE EXCEPTION '下請けの作業員は担当者につなげません。';
  END IF;
  -- 作業員画面のログインがある社員は、同じログインの担当者にしかつなげない（別人のなりすましを防ぐ）
  IF NEW.worker_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM "Workers" w
        WHERE w.id = NEW.worker_id
          AND w.auth_user_id IS NOT NULL
          AND w.auth_user_id IS DISTINCT FROM NEW.auth_user_id) THEN
    RAISE EXCEPTION 'この社員は別のログインに結びついているため、この担当者にはつなげません。';
  END IF;
  -- 担当者兼作業員（同じログインの作業員がいる担当者）は、その作業員にしかつなげない
  -- （current_employee_id() と current_worker_id() が別の社員を指さないようにする）
  IF NEW.worker_id IS NOT NULL AND NEW.auth_user_id IS NOT NULL THEN
    SELECT w.id INTO v_login_worker_id
      FROM "Workers" w
     WHERE w.auth_user_id = NEW.auth_user_id
     LIMIT 1;
    IF v_login_worker_id IS NOT NULL AND v_login_worker_id <> NEW.worker_id THEN
      RAISE EXCEPTION 'この担当者は作業員画面のログインが別の社員と同じため、その社員にしかつなげません。';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.protect_office_staff_worker_id() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_protect_office_staff_worker_id ON public.office_staff;
CREATE TRIGGER trg_protect_office_staff_worker_id
  BEFORE INSERT OR UPDATE OF worker_id, auth_user_id ON public.office_staff
  FOR EACH ROW EXECUTE FUNCTION public.protect_office_staff_worker_id();

-- ---------- 3. ログインしている人の社員 ID ----------
-- 担当者なら office_staff.worker_id、作業員の個人アカウント（担当者兼作業員を含む）なら current_worker_id()。
-- 共有アカウントと、どの社員にもつながっていない担当者は NULL。退職した社員は NULL。
-- 組織表・有給の RLS と RPC はこれで本人を判定する。current_worker_id() は今の意味（日報を出す作業員）のまま変えない。
CREATE OR REPLACE FUNCTION public.current_employee_id()
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT w.id
       FROM office_staff s
       JOIN "Workers" w ON w.id = s.worker_id
      WHERE auth.uid() IS NOT NULL
        AND s.auth_user_id = auth.uid()
        AND w.subcontractor_id IS NULL
        AND NOT public.is_resigned(w.resignation_date::text)
      LIMIT 1),
    (SELECT w.id FROM "Workers" w
      WHERE w.id = public.current_worker_id()
        AND w.subcontractor_id IS NULL)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.current_employee_id() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_employee_id() TO authenticated;
