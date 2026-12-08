"""Run actual departure time (Projects.actual_departure_time) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-actual-departure-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-site-manager-overtime-db.py (fixtures + M1〜M4), then applies
20261130000000_early_overtime_conditions.sql, 20261202000000_site_manager_overtime_approval.sql and
supabase/migrations/20261209000000_project_actual_departure_time.sql.
"""
import argparse
import uuid
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
args = parser.parse_args()
if args.port == 5432:
    parser.error('Use a separate test cluster port, not 5432.')
root = Path(__file__).resolve().parents[1]
database = 'actual_departure_test_' + uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', str(args.port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']


def raw(sql, db=database):
    return subprocess.run(base + ['-d', db], input=sql, text=True, encoding='utf-8', capture_output=True)


def uid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


def run(sql, user=None, role='authenticated', fail=None):
    prefix = f"SET ROLE {role}; SET request.jwt.claim.sub='{uid(user) if user else ''}';\n"
    result = raw(prefix + sql)
    if fail:
        assert result.returncode and fail in result.stderr, (sql, result.stdout, result.stderr)
    else:
        assert result.returncode == 0, (sql, result.stderr)
    return result.stdout.strip()


def service(sql):
    return run(sql, role='service_role')


def admin_sql(sql, fail=None):
    result = raw(sql)
    if fail:
        assert result.returncode and fail in result.stderr, (sql, result.stderr)
    else:
        assert result.returncode == 0, (sql, result.stderr)
    return result.stdout.strip()


def apply(file):
    result = raw((root / file).read_text(encoding='utf-8'))
    assert result.returncode == 0, (file, result.stderr)


def expect(actual, wanted, label):
    assert actual == wanted, (label, actual, wanted)


passed = []


def check(name, action):
    action()
    passed.append(name)
    print('PASS', name, flush=True)


ADMIN_A, OFFICE = 2, 4
TANAKA, SUZUKI, SPARE = 101, 102, 105

# ---------------------------------------------------------
# 土台: test-site-manager-overtime-db.py と同じ順で M4 まで流す
# ---------------------------------------------------------
assert raw(f'CREATE DATABASE {database}', db='postgres').returncode == 0
for file in ['tests/db/login-id-fixture.sql',
             'supabase/migrations/20261026100000_password_change_logs.sql',
             'supabase/migrations/20261107000000_login_id_management.sql',
             'supabase/migrations/20261107010000_password_change_logs_forwarded_for.sql',
             'tests/db/worker-login-fixture.sql',
             'supabase/migrations/20261107020000_worker_personal_login.sql',
             'supabase/migrations/20261110000000_merge_worker_login_into_staff.sql']:
    apply(file)

for worker, user in [(1, TANAKA), (2, SUZUKI), (5, SPARE)]:
    service(f"SELECT link_worker_login('{uid(ADMIN_A)}', {worker}, '{uid(user)}')")

admin_sql("BEGIN; SELECT set_config('app.bypass_staff_protect_trigger', 'on', true); "
          "UPDATE office_staff SET role = 'viewer' WHERE id = 5; COMMIT;")
for file in ['supabase/migrations/20261120000000_close_shared_worker_account.sql',
             'supabase/migrations/20260930000000_create_worker_daily_break_settings.sql',
             'tests/db/daily-report-hardening-fixture.sql',
             'supabase/migrations/20261120010000_daily_report_rpc_v2.sql',
             'tests/db/daily-report-rls-fixture.sql',
             'supabase/migrations/20261112020000_ninku_exclude_subcontractors.sql',
             'supabase/migrations/20261120020000_daily_report_rls_tighten.sql',
             'supabase/migrations/20261120030000_daily_report_enforce.sql']:
    apply(file)

# 20261130000000 は system_settings（id = 1 の 1 行）に列を足すので、表の代わりを作る
admin_sql('CREATE TABLE IF NOT EXISTS public.system_settings (id integer PRIMARY KEY); '
          'INSERT INTO public.system_settings (id) VALUES (1) ON CONFLICT DO NOTHING')
# _calc_early_split が使う 08:00 前の時間の関数（20261105040000）だけを取り出して作る
_early_src = (root / 'supabase/migrations/20261105040000_compute_early_overtime_in_db.sql').read_text(encoding='utf-8')
_early_start = _early_src.index('CREATE OR REPLACE FUNCTION public._calc_early_overtime_hours')
admin_sql(_early_src[_early_start:_early_src.index('$function$;', _early_start) + len('$function$;')])
for file in ['supabase/migrations/20261130000000_early_overtime_conditions.sql',
             'supabase/migrations/20261202000000_site_manager_overtime_approval.sql']:
    apply(file)

MIG = 'supabase/migrations/20261209000000_project_actual_departure_time.sql'
check('migration applies', lambda: apply(MIG))
check('migration is re-runnable', lambda: apply(MIG))

# ---------------------------------------------------------
# データ: 現場A（id 1）は移動 75 分 → 目安 06:45。田中が 12/8 に 06:30 出発・08:00 開始
# ---------------------------------------------------------
admin_sql("UPDATE system_settings SET early_rule_start_date = '2026-12-01' WHERE id = 1")
admin_sql('UPDATE "Projects" SET travel_minutes = 75, work_start_allowed_time = NULL WHERE id = 1')
admin_sql('INSERT INTO "TaskRecords" (project_id, project_task_id, worker_name, date, start_time, end_time, hours, overtime_hours) '
          "SELECT 1, (SELECT min(id) FROM \"ProjectTasks\" WHERE \"projectId\" = 1), '田中 太郎', '2026-12-08', '08:00', '17:00', 7.5, 0")
admin_sql('INSERT INTO "WorkerDailyDepartures" (worker_name, date, project_id, departure_time) '
          "VALUES ('田中 太郎', '2026-12-08', 1, '06:30')")


def departure():
    admin_sql("SELECT _refresh_worker_departure('田中 太郎', '2026-12-08')")
    return admin_sql('SELECT travel_hours, early_ok_hours, early_unapproved_hours FROM "WorkerDailyDepartures" '
                     "WHERE worker_name = '田中 太郎' AND date = '2026-12-08'")


check('実際の出発時間が未設定なら目安 06:45 より前の 0.25h が承認対象', lambda: expect(
    departure(), '1.50|1.25|0.25', 'target'))
check('実際の出発時間を 06:30 にすると承認不要', lambda: (
    admin_sql("UPDATE \"Projects\" SET actual_departure_time = '06:30' WHERE id = 1"),
    expect(departure(), '1.50|1.50|0.00', 'actual'))[-1])
check('実際の出発時間 06:45 なら 06:30 出発は 0.25h が承認対象', lambda: (
    admin_sql("UPDATE \"Projects\" SET actual_departure_time = '06:45' WHERE id = 1"),
    expect(departure(), '1.50|1.25|0.25', 'later'))[-1])
check('移動時間が無い現場は実際の出発時間があっても 08:00 より前がすべて承認対象', lambda: (
    admin_sql('UPDATE "Projects" SET travel_minutes = NULL, actual_departure_time = \'06:30\' WHERE id = 1'),
    expect(departure(), '1.50|0.00|1.50', 'no travel'))[-1])
check('08:00 以降の実際の出発時間は入れられない', lambda: admin_sql(
    "UPDATE \"Projects\" SET actual_departure_time = '08:00' WHERE id = 1",
    fail='projects_actual_departure_time_check'))
check('projects_directory に実際の出発時間が出る', lambda: expect(
    run('SELECT actual_departure_time FROM projects_directory WHERE id = 1', TANAKA), '06:30:00', 'directory'))
check('計算し直しで既存の出発時間が新しい基準になる', lambda: (
    admin_sql('UPDATE "Projects" SET travel_minutes = 75, actual_departure_time = NULL WHERE id = 1'),
    departure(),
    admin_sql("UPDATE \"Projects\" SET actual_departure_time = '06:30' WHERE id = 1"),
    run("SELECT recalc_project_early_overtime(1, '2026-12-01', false)", OFFICE),
    expect(admin_sql('SELECT early_unapproved_hours FROM "WorkerDailyDepartures" '
                     "WHERE worker_name = '田中 太郎' AND date = '2026-12-08'"), '0.00', 'recalc'))[-1])

raw(f'DROP DATABASE {database}', db='postgres')
print(f'{len(passed)} checks passed')
