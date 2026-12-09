-- Isolated PostgreSQL fixture for scripts/test-admin-task-record-db.py. No production data or credentials.
-- 20261130000000_early_overtime_conditions.sql で増えた、承認申請の同期に使う列と表だけを足す。
-- 関数（_late_overtime_total など）はテストスクリプトがマイグレーションから抜き出して入れる。
ALTER TABLE public."TaskRecords" ADD COLUMN IF NOT EXISTS early_unapproved_hours numeric NOT NULL DEFAULT 0;
ALTER TABLE public."OvertimeApprovals" ADD COLUMN IF NOT EXISTS requested_early_hours numeric NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS public."WorkerDailyDepartures" (
  worker_name text NOT NULL, date date NOT NULL, project_id bigint NOT NULL, departure_time time NOT NULL,
  travel_hours numeric NOT NULL DEFAULT 0, early_ok_hours numeric NOT NULL DEFAULT 0,
  early_unapproved_hours numeric NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (worker_name, date)
);
