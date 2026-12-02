"""Run site manager overtime approval (docs/specs/site-manager-overtime-approval.md) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-site-manager-overtime-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-daily-report-hardening-db.py (fixtures + M1〜M4), then applies
supabase/migrations/20261202000000_site_manager_overtime_approval.sql.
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
database = 'site_manager_overtime_test_' + uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', str(args.port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']


def raw(sql, db=database):
    return subprocess.run(base + ['-d', db], input=sql, text=True, encoding='utf-8', capture_output=True)


def uid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


def run(sql, user=None, role='authenticated', fail=None):
    """user（auth.users の UUID 末尾）としてログインした状態か、service_role で実行する。"""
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


# 担当者（tests/db/login-id-fixture.sql）と作業員の Auth ユーザー（tests/db/worker-login-fixture.sql）
ADMIN_A, OFFICE = 2, 4
TANAKA, SUZUKI, SPARE = 101, 102, 105

# ---------------------------------------------------------
# 土台: test-daily-report-hardening-db.py と同じ順で M4 まで流す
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

# 田中（作業員1）・鈴木（作業員2）・未発行 五郎（作業員5）は作業員の個人アカウント
for worker, user in [(1, TANAKA), (2, SUZUKI), (5, SPARE)]:
    service(f"SELECT link_worker_login('{uid(ADMIN_A)}', {worker}, '{uid(user)}')")

# M1 は role = worker の共有アカウントが残っていると止まるので、閲覧者に変えてから流す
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

# 20261130000000（早出の条件）は土台に入れていない。projects_directory を作り直すのに要る 2 列だけ足す
admin_sql('ALTER TABLE public."Projects" ADD COLUMN IF NOT EXISTS travel_minutes integer, '
          'ADD COLUMN IF NOT EXISTS work_start_allowed_time time')

MIG = 'supabase/migrations/20261202000000_site_manager_overtime_approval.sql'
check('migration applies', lambda: apply(MIG))
check('migration is re-runnable', lambda: apply(MIG))

# ---------------------------------------------------------
# データ: 現場A（id 1）の職長は田中。現場管理者は 1 番目 鈴木（承認者）、2 番目 五郎
# ---------------------------------------------------------
admin_sql('UPDATE "Projects" SET site_manager_1_worker_id = 2, site_manager_2_worker_id = 5 WHERE id = 1')
admin_sql('INSERT INTO "OvertimeApprovals" (id, project_id, worker_name, date, status, requested_hours, updated_at) VALUES '
          "(101, 1, '未発行 五郎', '2026-12-01', 'pending', 1, now()), "   # 管理者 2 番目の申請
          "(102, 1, '鈴木 次郎', '2026-12-01', 'pending', 2, now()), "     # 管理者 1 番目の自分の申請
          "(103, 1, '予定 四郎', '2026-12-01', 'pending', 1.5, now()), "   # 管理者でない作業員の申請
          "(104, 1, '未発行 五郎', '2026-12-02', 'pending', 1, now()), "   # 事務が承認する管理者の申請
          "(105, 3, '田中 太郎', '2026-12-01', 'pending', 1, now())")      # 現場C（職長は鈴木・管理者なし）


def seen(id_):
    hours, updated = admin_sql(
        f'SELECT requested_hours, updated_at FROM "OvertimeApprovals" WHERE id = {id_}').split('|')
    return f"{hours}, '{updated}'"


def status(id_):
    return admin_sql(f'SELECT status FROM "OvertimeApprovals" WHERE id = {id_}')


# ---------------------------------------------------------
# 制約
# ---------------------------------------------------------
check('packed: 1 番目を空けて 2 番目だけは入れられない', lambda: admin_sql(
    'UPDATE "Projects" SET site_manager_1_worker_id = NULL WHERE id = 1',
    fail='projects_site_managers_packed_check'))
check('packed: 3 番目だけ・4 番目だけも入れられない', lambda: admin_sql(
    'UPDATE "Projects" SET site_manager_4_worker_id = 6 WHERE id = 1',
    fail='projects_site_managers_packed_check'))
check('distinct: 職長と同じ人は管理者に入れられない', lambda: admin_sql(
    'UPDATE "Projects" SET site_manager_3_worker_id = 1 WHERE id = 1',
    fail='projects_site_managers_distinct_check'))
check('distinct: 管理者の中で重複できない', lambda: admin_sql(
    'UPDATE "Projects" SET site_manager_3_worker_id = 2 WHERE id = 1',
    fail='projects_site_managers_distinct_check'))
check('distinct: 管理者を職長にもできない', lambda: admin_sql(
    'UPDATE "Projects" SET foreman_worker_id = 5 WHERE id = 1',
    fail='projects_site_managers_distinct_check'))

# ---------------------------------------------------------
# RLS: 読める申請
# ---------------------------------------------------------
def visible(user):
    return run('SELECT string_agg(id::text, \',\' ORDER BY id) FROM "OvertimeApprovals" WHERE id >= 101', user)


check('職長は管理者の申請を読めない（管理者以外の申請だけ）', lambda: expect(visible(TANAKA), '103,105', 'tanaka'))
check('管理者 1 番目は管理者の申請を読める（作業員の申請は読めない）', lambda: expect(visible(SUZUKI), '101,102,104,105', 'suzuki'))
check('管理者 2 番目は自分の申請だけ', lambda: expect(visible(SPARE), '101,104', 'spare'))
check('projects_directory に管理者の列が出る', lambda: expect(
    run('SELECT site_manager_1_worker_id || \',\' || site_manager_2_worker_id FROM projects_directory WHERE id = 1', SPARE),
    '2,5', 'directory'))

# ---------------------------------------------------------
# 承認
# ---------------------------------------------------------
check('職長は管理者の申請を承認できない', lambda: run(
    f"SELECT approve_overtime(101, '田中 太郎', 1, {seen(101)})", TANAKA,
    fail='現場管理者の残業を承認できるのは'))
check('管理者 2 番目は承認できない', lambda: run(
    f"SELECT approve_overtime(101, '未発行 五郎', 5, {seen(101)})", SPARE,
    fail='現場管理者の残業を承認できるのは'))
check('管理者 1 番目は作業員の申請を承認できない', lambda: run(
    f"SELECT approve_overtime(103, '鈴木 次郎', 2, {seen(103)})", SUZUKI,
    fail='残業を承認できるのはこの現場の職長のみです'))
check('管理者 1 番目が管理者 2 番目の申請を承認できる', lambda: (
    run(f"SELECT approve_overtime(101, '鈴木 次郎', 2, {seen(101)})", SUZUKI),
    expect(status(101), 'approved', 'approved'),
    expect(admin_sql('SELECT approved_by, acknowledged_at IS NULL FROM "OvertimeApprovals" WHERE id = 101'),
           '鈴木 次郎|t', 'approver and notice'))[-1])
check('管理者 1 番目は自分の申請を自己承認できる（お知らせは確認済み）', lambda: (
    run(f"SELECT approve_overtime(102, '鈴木 次郎', 2, {seen(102)})", SUZUKI),
    expect(admin_sql('SELECT status, acknowledged_at IS NOT NULL FROM "OvertimeApprovals" WHERE id = 102'),
           'approved|t', 'self'))[-1])
check('職長は作業員の申請を承認できる', lambda: (
    run(f"SELECT approve_overtime(103, '田中 太郎', 1, {seen(103)})", TANAKA),
    expect(status(103), 'approved', 'approved'))[-1])
check('事務は管理者の申請も承認できる', lambda: (
    run("SELECT approve_overtime(104, '事務', NULL)", OFFICE),
    expect(status(104), 'approved', 'approved'))[-1])
check('管理者のいない現場は今までどおり職長が承認する', lambda: (
    run(f"SELECT approve_overtime(105, '鈴木 次郎', 2, {seen(105)})", SUZUKI),
    expect(status(105), 'approved', 'approved'))[-1])

# 設定を変えると、承認待ちの振り分けも変わる（承認する時点の設定で決まる）
admin_sql("INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours, updated_at) "
          "VALUES (106, 1, '未発行 五郎', '2026-12-03', 'pending', 1, now())")
admin_sql('UPDATE "Projects" SET site_manager_2_worker_id = NULL WHERE id = 1')
check('管理者から外すと、その人の承認待ちは職長に移る', lambda: (
    expect(visible(TANAKA).split(',').count('106'), 1, 'tanaka sees'),
    run(f"SELECT approve_overtime(106, '鈴木 次郎', 2, {seen(106)})", SUZUKI, fail='職長のみ'),
    run(f"SELECT approve_overtime(106, '田中 太郎', 1, {seen(106)})", TANAKA),
    expect(status(106), 'approved', 'approved'))[-1])

# ---------------------------------------------------------
# 作業員の削除: 管理者の枠から外して上に詰め直す
# ---------------------------------------------------------
admin_sql('UPDATE "Projects" SET site_manager_1_worker_id = 7, site_manager_2_worker_id = 6 WHERE id = 2')


def delete_repacks():
    admin_sql('DELETE FROM "Workers" WHERE id = 7')
    expect(admin_sql('SELECT site_manager_1_worker_id, site_manager_2_worker_id IS NULL FROM "Projects" WHERE id = 2'),
           '6|t', 'repacked')


check('管理者 1 番目の作業員を削除すると、2 番目が 1 番目に繰り上がる', delete_repacks)

print(f'{len(passed)} site manager overtime DB regressions passed; isolated database: {database}')
