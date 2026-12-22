"""Run project contract amount / project_tasks_directory (docs/roadmap.md P2-2) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-project-contract-amount-db.py --port 55432
Creates a fresh database with synthetic records and drops it at the end; never accepts a remote host.
"""
import argparse
import json
import os
import subprocess
import uuid
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
args = parser.parse_args()
if args.port == 5432:
    parser.error('Use a separate test cluster port, not 5432.')
root = Path(__file__).resolve().parents[1]
database = 'project_contract_test_' + uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', str(args.port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']


def raw(sql, db=database):
    env = {**os.environ, 'PGOPTIONS': '-c lc_messages=C', 'LANGUAGE': 'en'}
    return subprocess.run(base + ['-d', db], input=sql, text=True, encoding='utf-8', errors='replace', capture_output=True, env=env)


def must(sql, db=database):
    result = raw(sql, db)
    assert result.returncode == 0, (sql[:200], result.stderr)
    return result.stdout.strip()


def run(sql, user=None, fail=None):
    """user（auth.users の UUID 末尾）としてログインした状態で実行する。user=None は未ログインの anon。"""
    role = 'authenticated' if user else 'anon'
    sub = f'00000000-0000-0000-0000-{user:012d}' if user else ''
    result = raw(f"SET ROLE {role}; SET request.jwt.claim.sub='{sub}';\n{sql}")
    if fail:
        assert result.returncode and fail in result.stderr, (sql, result.stdout, result.stderr)
    else:
        assert result.returncode == 0, (sql, result.stderr)
    return result.stdout.strip()


passed = 0


def check(name, actual, wanted=None):
    global passed
    if wanted is not None:
        assert actual == wanted, (name, actual, wanted)
    passed += 1
    print('PASS', name, flush=True)


ADMIN, OFFICE, FOREMAN, WORKER, VIEWER = 1, 2, 3, 4, 5
MIGRATIONS = root / 'supabase/migrations'

must(f'CREATE DATABASE {database}', db='postgres')
try:
    must((root / 'tests/db/subcontractors-fixture.sql').read_text(encoding='utf-8'))
    must('''
    -- 本番と同じポリシー（Projects は管理者・事務だけ、ProjectTasks は作業員も読める）
    ALTER TABLE public."Projects" ENABLE ROW LEVEL SECURITY;
    CREATE POLICY projects_office_all ON public."Projects" TO authenticated
      USING (is_office_or_admin()) WITH CHECK (is_office_or_admin());
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."Projects" TO authenticated;
    CREATE VIEW public.projects_directory AS SELECT id, name FROM public."Projects" WHERE is_staff();
    GRANT SELECT ON public.projects_directory TO authenticated;
    CREATE TABLE public."ProjectTasks" (
      id bigint PRIMARY KEY, created_at timestamptz DEFAULT now(), "startDate" date, "endDate" date, "order" bigint, status text,
      "projectId" bigint, "serviceMasterId" bigint, target_hours bigint, progress_percentage bigint, name text,
      estimated_amount numeric NOT NULL DEFAULT 0);
    ALTER TABLE public."ProjectTasks" ENABLE ROW LEVEL SECURITY;
    CREATE POLICY project_tasks_office_all ON public."ProjectTasks" TO authenticated
      USING (is_office_or_admin()) WITH CHECK (is_office_or_admin());
    CREATE POLICY project_tasks_select_worker ON public."ProjectTasks" FOR SELECT TO authenticated
      USING (current_staff_role() = 'worker');
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."ProjectTasks" TO authenticated;
    INSERT INTO "ProjectTasks" (id, "projectId", name, target_hours, estimated_amount) VALUES (10, 1, '下塗り', 100, 350000);
    ''')
    first = (MIGRATIONS / '20261226000000_project_contract_amount.sql').read_text(encoding='utf-8')
    must(first)
    must(first)
    check('the first migration can be applied twice', True)

    check('office can write and read the contract amount', run('UPDATE "Projects" SET contract_amount=1500000 WHERE id=1 RETURNING contract_amount', OFFICE), '1500000')
    check('it can be cleared again', run('UPDATE "Projects" SET contract_amount=NULL WHERE id=1 RETURNING contract_amount IS NULL', ADMIN), 't')
    check('zero is allowed', run('UPDATE "Projects" SET contract_amount=0 WHERE id=1 RETURNING contract_amount', ADMIN), '0')
    check('negative amounts are rejected', run('UPDATE "Projects" SET contract_amount=-1 WHERE id=1', OFFICE, fail='projects_contract_amount_check'))
    for label, user in [('foreman', FOREMAN), ('worker', WORKER), ('viewer', VIEWER)]:
        check(f'{label} sees no contract amount', run('SELECT count(contract_amount) FROM "Projects"', user), '0')
        check(f'{label} cannot find it in projects_directory', run('SELECT contract_amount FROM projects_directory', user, fail='does not exist'))
    check('anon cannot read projects', run('SELECT contract_amount FROM "Projects"', fail='permission denied'))

    for label, user in [('admin', ADMIN), ('office', OFFICE), ('foreman', FOREMAN), ('worker', WORKER)]:
        check(f'{label} reads tasks from the view', run('SELECT name, target_hours FROM project_tasks_directory', user), '下塗り|100')
    check('the view has no amount', run('SELECT estimated_amount FROM project_tasks_directory', WORKER, fail='does not exist'))
    check('viewer gets nothing from the view', run('SELECT count(*) FROM project_tasks_directory', VIEWER), '0')
    check('anon cannot read the view', run('SELECT * FROM project_tasks_directory', fail='permission denied'))
    check('the view is read only', run("UPDATE project_tasks_directory SET name='x'", OFFICE, fail='permission denied'))

    check('before the second migration the old worker screen still works', run('SELECT count(*) FROM "ProjectTasks"', WORKER), '1')
    must((MIGRATIONS / '20261226010000_project_tasks_drop_worker_select.sql').read_text(encoding='utf-8'))
    check('after it the worker cannot read task amounts', run('SELECT count(estimated_amount) FROM "ProjectTasks"', WORKER), '0')
    check('the worker still reads the view', run('SELECT count(*) FROM project_tasks_directory', WORKER), '1')
    check('office is unaffected', run('SELECT estimated_amount FROM "ProjectTasks"', OFFICE), '350000')
finally:
    raw(f'DROP DATABASE IF EXISTS {database}', db='postgres')
print(f'{passed} checks passed')
