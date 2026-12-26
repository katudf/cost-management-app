"""Run cost_settings / labor rate visibility (docs/roadmap.md P2-2) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-cost-settings-db.py --port 55432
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
database = 'cost_settings_test_' + uuid.uuid4().hex[:12]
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
    -- 本番と同じ: 管理者は読み書き、事務・作業員・閲覧者は読むだけ
    CREATE TABLE public.system_settings (id integer PRIMARY KEY, hourly_wage integer NOT NULL DEFAULT 3500, company_name text);
    INSERT INTO public.system_settings VALUES (1, 4100, '会社');
    ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY system_settings_admin_all ON public.system_settings TO authenticated USING (is_admin()) WITH CHECK (is_admin());
    CREATE POLICY system_settings_select_staff ON public.system_settings FOR SELECT TO authenticated
      USING (current_staff_role() IN ('office', 'worker', 'viewer'));
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_settings TO authenticated;
    ''')
    first = (MIGRATIONS / '20261227000000_cost_settings.sql').read_text(encoding='utf-8')
    second = (MIGRATIONS / '20261227010000_system_settings_drop_hourly_wage.sql').read_text(encoding='utf-8')
    WAGE = 'SELECT hourly_wage FROM cost_settings'
    must(first)
    check('the current rate is copied', run(WAGE, OFFICE), '4100')
    must('UPDATE cost_settings SET hourly_wage=4200')
    must(first)
    check('applying it again keeps the newer rate', run(WAGE, ADMIN), '4200')

    for label, user in [('foreman', FOREMAN), ('worker', WORKER), ('viewer', VIEWER)]:
        check(f'{label} cannot read the rate', run('SELECT count(*) FROM cost_settings', user), '0')
    check('anon cannot read the rate', run(WAGE, fail='permission denied'))
    check('admin can change the rate', run('UPDATE cost_settings SET hourly_wage=4300 WHERE id=1 RETURNING hourly_wage', ADMIN), '4300')
    check('office cannot change the rate', run('UPDATE cost_settings SET hourly_wage=1 WHERE id=1 RETURNING id', OFFICE), '')
    check('worker cannot change the rate', run('UPDATE cost_settings SET hourly_wage=1 WHERE id=1 RETURNING id', WORKER), '')
    check('nobody can add a second row', run('INSERT INTO cost_settings VALUES (2, 1)', ADMIN, fail='permission denied'))
    check('negative rates are rejected', run('UPDATE cost_settings SET hourly_wage=-1 WHERE id=1', ADMIN, fail='check constraint'))

    run('UPDATE system_settings SET hourly_wage=4400 WHERE id=1', ADMIN)
    check('a change from the old screen is carried over', run(WAGE, OFFICE), '4400')
    must('UPDATE cost_settings SET hourly_wage=4500')
    run("UPDATE system_settings SET company_name='新会社', hourly_wage=4400 WHERE id=1", ADMIN)
    check('saving other settings on the old screen does not undo a newer rate', run(WAGE, OFFICE), '4500')

    must('CREATE TABLE keep AS SELECT * FROM cost_settings; DELETE FROM cost_settings')
    assert 'cost_settings' in raw(second).stderr
    must('INSERT INTO cost_settings SELECT * FROM keep')
    check('the drop is refused while the new table is empty', run('SELECT hourly_wage FROM system_settings', WORKER), '4400')
    must(second)
    check('after the drop workers cannot see the old column', run('SELECT hourly_wage FROM system_settings', WORKER, fail='does not exist'))
    check('workers still read other settings', run('SELECT company_name FROM system_settings', WORKER), '新会社')
    check('admin can still save other settings', run("UPDATE system_settings SET company_name='A' WHERE id=1 RETURNING company_name", ADMIN), 'A')
    check('the rate is kept', run(WAGE, OFFICE), '4500')

    third = (MIGRATIONS / '20261231000000_cost_settings_estimate_ninku_price.sql').read_text(encoding='utf-8')
    must(third)
    must(third)
    PRICE = 'SELECT hourly_wage, estimate_ninku_price FROM cost_settings'
    check('the estimate price starts empty and the rate is kept', run(PRICE, OFFICE), '4500|')
    check('admin can set the estimate price', run('UPDATE cost_settings SET estimate_ninku_price=20000 WHERE id=1 RETURNING hourly_wage, estimate_ninku_price', ADMIN), '4500|20000')
    check('office can read but not change it', run('UPDATE cost_settings SET estimate_ninku_price=1 WHERE id=1 RETURNING id', OFFICE) + run(PRICE, OFFICE), '4500|20000')
    check('worker cannot read it', run('SELECT count(estimate_ninku_price) FROM cost_settings', WORKER), '0')
    check('zero is rejected', run('UPDATE cost_settings SET estimate_ninku_price=0 WHERE id=1', ADMIN, fail='check constraint'))
finally:
    raw(f'DROP DATABASE IF EXISTS {database}', db='postgres')
print(f'{passed} checks passed')
