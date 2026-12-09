-- Isolated PostgreSQL fixture for scripts/test-admin-task-record-db.py. No production data or credentials.
-- 20261105030000 → 20261105040000 →（admin-task-record-fixture-early.sql）→ 20261210000000 を流す前の状態を、使う列と制約だけで作る。
-- ロールの判定（is_office_or_admin）は設定値 test.staff_role で切り替える代用品。
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO authenticated, anon;

CREATE FUNCTION public.is_office_or_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('test.staff_role', true), '') IN ('office', 'admin');
$$;

CREATE TABLE public."ProjectTasks" (
  id bigserial PRIMARY KEY, "projectId" bigint, name text, progress_percentage bigint
);
CREATE TABLE public."TaskRecords" (
  id bigserial PRIMARY KEY, project_id bigint NOT NULL, project_task_id bigint NOT NULL, date date NOT NULL,
  worker_name text NOT NULL, hours float8 NOT NULL DEFAULT 0, overtime_hours numeric NOT NULL DEFAULT 0,
  start_time time, end_time time, note text, work_allowance boolean DEFAULT false,
  updated_at timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX task_records_worker_slot_key
  ON public."TaskRecords" (worker_name, date, project_task_id, start_time)
  WHERE start_time IS NOT NULL;
CREATE TABLE public."OvertimeApprovals" (
  id bigserial PRIMARY KEY, project_id bigint, worker_name text, date date, status text,
  requested_hours numeric, approved_hours numeric, approved_by text, approved_at timestamptz,
  reason text, updated_at timestamptz DEFAULT now(),
  UNIQUE (project_id, worker_name, date)
);
CREATE TABLE public."WorkAllowanceApprovals" (
  id bigserial PRIMARY KEY, project_id bigint, worker_name text, date date, status text,
  task_names text[], approved_task_names text[], approved_by text, approved_at timestamptz,
  updated_at timestamptz DEFAULT now(),
  UNIQUE (project_id, worker_name, date)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public."TaskRecords", public."OvertimeApprovals", public."WorkAllowanceApprovals"
  TO authenticated;

-- 現場1 の作業項目
INSERT INTO public."ProjectTasks" (id, "projectId", name) VALUES (1, 1, '塗装'), (2, 1, '足場'), (3, 2, '他現場');
