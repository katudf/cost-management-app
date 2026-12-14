-- =========================================================
-- 組織表（設計: docs/specs/organization-chart.md）
--
-- 1. departments: 部署の階層（親）と部署長
-- 2. Workers.department_id: 社員の所属（1 人 1 部署）
-- 3. organization_change_logs: 部署と所属の変更の履歴
-- 4. resolve_approval_chain(): 申請者の承認者を下の段から順に返す（有給の承認で使う）
--
-- 前提: 20261214000000_employee_master.sql（Workers を社員マスタにする）
-- =========================================================

-- ---------- 1. departments ----------
CREATE TABLE IF NOT EXISTS public.departments (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           text    NOT NULL CHECK (btrim(name) <> ''),
  parent_id      bigint  REFERENCES public.departments(id) ON DELETE RESTRICT,
  head_worker_id bigint  REFERENCES public."Workers"(id) ON DELETE SET NULL,
  head_title     text,
  display_order  integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);

COMMENT ON TABLE public.departments IS '部署の階層。承認者は所属部署から親へたどった部署長（docs/specs/organization-chart.md §3）';
COMMENT ON COLUMN public.departments.head_worker_id IS '部署長。空席は NULL';
COMMENT ON COLUMN public.departments.head_title IS '部署長の役職名（表示用。承認の判定には使わない）';
COMMENT ON COLUMN public.departments.is_active IS '廃止した部署は false（履歴のため消さない）';

CREATE INDEX IF NOT EXISTS departments_parent_id_idx ON public.departments (parent_id);

-- ---------- 2. Workers.department_id ----------
ALTER TABLE public."Workers"
  ADD COLUMN IF NOT EXISTS department_id bigint REFERENCES public.departments(id) ON DELETE RESTRICT;

COMMENT ON COLUMN public."Workers".department_id IS '所属部署（1 人 1 部署）。部署長もその部署に所属させる。下請けの作業員は NULL';

CREATE INDEX IF NOT EXISTS workers_department_id_idx ON public."Workers" (department_id) WHERE department_id IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workers_department_subcontractor_check') THEN
    ALTER TABLE public."Workers" ADD CONSTRAINT workers_department_subcontractor_check
      CHECK (subcontractor_id IS NULL OR department_id IS NULL);
  END IF;
END $$;

-- ---------- 3. 部署の整合性 ----------
-- 親の循環・廃止した部署への付け替え・使われている部署の廃止・下請けの部署長を止める
CREATE OR REPLACE FUNCTION public.check_department_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cursor bigint := NEW.parent_id;
  v_depth  integer := 0;
BEGIN
  NEW.updated_at := now();

  -- 親の確認は、作るときと親を変えたときだけ（名前の変更や、部署長の削除による SET NULL では見ない）
  IF NEW.parent_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
    -- 2 人が同時に親を付け替えて循環しないよう、木の付け替えを 1 つずつにする
    PERFORM pg_advisory_xact_lock(hashtext('public.departments.parent_id'));
    IF NOT EXISTS (SELECT 1 FROM departments d WHERE d.id = NEW.parent_id AND d.is_active) THEN
      RAISE EXCEPTION '廃止した部署の下には置けません。';
    END IF;
    -- 親をたどって自分に戻ったら循環
    WHILE v_cursor IS NOT NULL LOOP
      IF v_cursor = NEW.id THEN
        RAISE EXCEPTION '部署の親子が循環します（自分の下の部署を親にはできません）。';
      END IF;
      v_depth := v_depth + 1;
      IF v_depth > 50 THEN
        RAISE EXCEPTION '部署の階層が深すぎます。';
      END IF;
      SELECT d.parent_id INTO v_cursor FROM departments d WHERE d.id = v_cursor;
    END LOOP;
  END IF;

  IF NEW.head_worker_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM "Workers" w WHERE w.id = NEW.head_worker_id AND w.subcontractor_id IS NOT NULL) THEN
    RAISE EXCEPTION '下請けの作業員は部署長にできません。';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.is_active AND NOT NEW.is_active THEN
    IF EXISTS (SELECT 1 FROM departments d WHERE d.parent_id = NEW.id AND d.is_active) THEN
      RAISE EXCEPTION '下に部署がある部署は廃止できません。先に下の部署を移すか廃止してください。';
    END IF;
    IF EXISTS (SELECT 1 FROM "Workers" w
                WHERE w.department_id = NEW.id AND NOT public.is_resigned(w.resignation_date::text)) THEN
      RAISE EXCEPTION '所属している社員がいる部署は廃止できません。先に社員を別の部署へ移してください。';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_department_integrity() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_check_department_integrity ON public.departments;
CREATE TRIGGER trg_check_department_integrity
  BEFORE INSERT OR UPDATE ON public.departments
  FOR EACH ROW EXECUTE FUNCTION public.check_department_integrity();

-- 社員を廃止した部署には所属させない
CREATE OR REPLACE FUNCTION public.check_worker_department()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.department_id IS NOT NULL
     AND NEW.department_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.department_id END)
     AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.id = NEW.department_id AND d.is_active) THEN
    RAISE EXCEPTION '廃止した部署には所属させられません。';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_worker_department() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_check_worker_department ON public."Workers";
CREATE TRIGGER trg_check_worker_department
  BEFORE INSERT OR UPDATE OF department_id ON public."Workers"
  FOR EACH ROW EXECUTE FUNCTION public.check_worker_department();

-- ---------- 4. 変更の履歴 ----------
CREATE TABLE IF NOT EXISTS public.organization_change_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  changed_by  uuid,
  target_type text   NOT NULL CHECK (target_type IN ('department', 'worker')),
  target_id   bigint NOT NULL,
  action      text   NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  before      jsonb,
  after       jsonb
);

COMMENT ON TABLE public.organization_change_logs IS '部署（departments）と所属（Workers.department_id）の変更の履歴。トリガーだけが書く';

CREATE INDEX IF NOT EXISTS organization_change_logs_target_idx
  ON public.organization_change_logs (target_type, target_id, changed_at DESC);

CREATE OR REPLACE FUNCTION public.log_department_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO organization_change_logs (changed_by, target_type, target_id, action, before, after)
  VALUES (
    auth.uid(), 'department',
    CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END,
    lower(TG_OP),
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) - 'updated_at' END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) - 'updated_at' END
  );
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.log_department_change() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_log_department_change ON public.departments;
CREATE TRIGGER trg_log_department_change
  AFTER INSERT OR UPDATE OR DELETE ON public.departments
  FOR EACH ROW EXECUTE FUNCTION public.log_department_change();

CREATE OR REPLACE FUNCTION public.log_worker_department_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.department_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.department_id END) THEN
    INSERT INTO organization_change_logs (changed_by, target_type, target_id, action, before, after)
    VALUES (
      auth.uid(), 'worker', NEW.id, lower(TG_OP),
      CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('department_id', OLD.department_id) END,
      jsonb_build_object('department_id', NEW.department_id)
    );
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.log_worker_department_change() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_log_worker_department_change ON public."Workers";
CREATE TRIGGER trg_log_worker_department_change
  AFTER INSERT OR UPDATE OF department_id ON public."Workers"
  FOR EACH ROW EXECUTE FUNCTION public.log_worker_department_change();

-- ---------- 5. 承認者のたどり方（設計書 §3） ----------
-- 申請者の所属部署から親へ上がり、各部署の部署長を承認者にする。次の段は飛ばす:
--   部署長が空席・退職済み・申請者本人・前の段と同じ人
-- 段の数は制限しない（有給の承認は呼び出し側で下から 2 段を使う）。所属がなければ 0 行。
-- 呼べるのは本人（current_employee_id()）と事務・管理者。ログインのない接続（DB の中の処理）は通す。
CREATE OR REPLACE FUNCTION public.resolve_approval_chain(p_worker_id bigint)
RETURNS TABLE (step integer, department_id bigint, approver_worker_id bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dept   bigint;
  v_parent bigint;
  v_head   bigint;
  v_step   integer := 0;
  v_depth  integer := 0;
  v_seen   bigint[] := ARRAY[]::bigint[];
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_office_or_admin()
     AND p_worker_id IS DISTINCT FROM public.current_employee_id() THEN
    RAISE EXCEPTION '他の社員の承認者は見られません。' USING ERRCODE = '42501';
  END IF;

  SELECT w.department_id INTO v_dept FROM "Workers" w WHERE w.id = p_worker_id;

  WHILE v_dept IS NOT NULL LOOP
    v_depth := v_depth + 1;
    EXIT WHEN v_depth > 50;
    SELECT d.parent_id,
           CASE WHEN h.id IS NOT NULL AND NOT public.is_resigned(h.resignation_date::text) THEN h.id END
      INTO v_parent, v_head
      FROM departments d
      LEFT JOIN "Workers" h ON h.id = d.head_worker_id
     WHERE d.id = v_dept;

    IF v_head IS NOT NULL AND v_head <> p_worker_id AND NOT (v_head = ANY (v_seen)) THEN
      v_step := v_step + 1;
      v_seen := v_seen || v_head;
      step := v_step;
      department_id := v_dept;
      approver_worker_id := v_head;
      RETURN NEXT;
    END IF;

    v_dept := v_parent;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_approval_chain(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_approval_chain(bigint) TO authenticated;

-- ---------- 6. RLS ----------
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;

-- 作業員画面でも自分の承認者を出すため、ログインしている人は全員読める（金額などは含まない）
DROP POLICY IF EXISTS departments_select_authenticated ON public.departments;
CREATE POLICY departments_select_authenticated ON public.departments
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS departments_write_office ON public.departments;
CREATE POLICY departments_write_office ON public.departments
  FOR ALL TO authenticated
  USING (public.is_office_or_admin())
  WITH CHECK (public.is_office_or_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.departments TO authenticated;

ALTER TABLE public.organization_change_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS organization_change_logs_select_office ON public.organization_change_logs;
CREATE POLICY organization_change_logs_select_office ON public.organization_change_logs
  FOR SELECT TO authenticated USING (public.is_office_or_admin());

GRANT SELECT ON public.organization_change_logs TO authenticated;
