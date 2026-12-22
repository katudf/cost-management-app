"""Run project cost summary RPC (docs/roadmap.md P2-1 / P2-3) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-project-cost-summary-db.py --port 55432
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
database = 'project_cost_test_' + uuid.uuid4().hex[:12]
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
    must((MIGRATIONS / '20261112000000_subcontractors_phase_a.sql').read_text(encoding='utf-8'))
    must('''
    CREATE TABLE public."ProjectTasks" (id bigint PRIMARY KEY, "projectId" bigint, target_hours bigint, progress_percentage bigint);
    CREATE TABLE public."TaskRecords" (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_id bigint, project_task_id bigint, hours double precision);
    CREATE TABLE public."WorkerDailyDepartures" (project_id bigint, travel_hours numeric);
    INSERT INTO "Projects" (id, name) VALUES (3, '工種なし');
    INSERT INTO "ProjectTasks" VALUES (10, 1, 100, 100), (11, 1, 50, 80), (12, 1, NULL, NULL), (20, 2, 10, 0);
    -- 99 は消えた工種、(1, 20) は別の現場の工種。どちらも画面側と同じく数えない
    INSERT INTO "TaskRecords" (project_id, project_task_id, hours) VALUES
      (1, 10, 40.5), (1, 10, 30), (1, 11, 60), (1, 11, NULL), (1, 99, 5), (1, 20, 7), (2, 20, 3);
    INSERT INTO "WorkerDailyDepartures" VALUES (1, 1.5), (1, 0.25);
    INSERT INTO "Subcontractors" (id, name, standard_unit_price) OVERRIDING SYSTEM VALUE VALUES (901, '試験塗装', 20000);
    INSERT INTO "SubcontractContracts" (project_id, subcontractor_id, type, contract_amount, start_date, end_date)
      VALUES (1, 901, '請負', 500000, '2026-11-10', '2026-11-20');
    INSERT INTO "SubcontractorRecords" (project_id, date, company_name, worker_count, unit_price, subcontractor_id) VALUES
      (1, '2026-11-09', '試験塗装', 2, 20000, 901),   -- 請負期間の前: 常用
      (1, '2026-11-15', '試験塗装', 3, 20000, 901),   -- 請負期間内: 契約金額に含まれる
      (1, '2026-11-15', '未登録の会社', 1, 15000, NULL);  -- 未紐づけ: 常用
    ''')
    must((MIGRATIONS / '20261225000000_project_cost_summaries.sql').read_text(encoding='utf-8'))

    CALL = 'SELECT COALESCE(json_agg(s ORDER BY s.project_id), \'[]\') FROM get_project_cost_summaries(ARRAY[{}]::bigint[]) s'
    rows = json.loads(run(CALL.format('1,2,3,1,999'), OFFICE))
    check('one row per existing project, duplicates and unknown ids ignored', [r['project_id'] for r in rows], [1, 2, 3])
    check('per-task actuals match the client rules', rows[0]['items'], [
        {'target': 100, 'actual': 70.5, 'progress': 100},
        {'target': 50, 'actual': 60, 'progress': 80},
        {'target': 0, 'actual': 0, 'progress': 0},
    ])
    check('subcontractor cost = joyo + ukeoi', rows[0]['subcontractor_cost'], 40000 + 15000 + 500000)
    check('same total as the previous RPC', str(rows[0]['subcontractor_cost']),
          run('SELECT get_project_subcontract_cost(1, NULL, NULL)::int', ADMIN))
    check('travel hours are summed', rows[0]['travel_hours'], 1.75)
    check('a project without tasks returns empty items and zero costs',
          [rows[2]['items'], rows[2]['subcontractor_cost'], rows[2]['travel_hours']], [[], 0, 0])
    check('empty input returns no rows', json.loads(run(CALL.format(''), ADMIN)), [])
    for label, user in [('foreman', FOREMAN), ('worker', WORKER), ('viewer', VIEWER)]:
        check(f'{label} is denied', run(CALL.format('1'), user, fail='権限がありません'))
    check('anon cannot execute', run(CALL.format('1'), fail='permission denied'))

    must((MIGRATIONS / '20261225010000_drop_foreman_subcontract_cost.sql').read_text(encoding='utf-8'))
    check('the foreman cost RPC is gone', run("SELECT get_project_subcontract_cost(1, 1, '田中 職長')", FOREMAN, fail='does not exist'))
    check('the summary still works after the drop', len(json.loads(run(CALL.format('1'), OFFICE))), 1)
finally:
    raw(f'DROP DATABASE IF EXISTS {database}', db='postgres')
print(f'{passed} checks passed')
