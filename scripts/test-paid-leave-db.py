"""Run paid leave phase 1 (docs/specs/paid-leave.md) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-employee-master-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-worker-login-db.py (login-id + worker-login fixtures),
then applies employee master, organization chart and 20261215000000_paid_leave_grants.sql.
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
database = 'paid_leave_test_' + uuid.uuid4().hex[:12]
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


# 担当者（tests/db/login-id-fixture.sql）: 1 system_admin / 2 admin / 4 office / 5 共有(worker) / 6 未発行の事務
# 作業員（tests/db/worker-login-fixture.sql）: 1 田中 / 2 鈴木 / 3 退職 / 5 未発行 / 6 事務兼 / 7 削除用
SYSADMIN, ADMIN_A, OFFICE, GENBA = 1, 2, 4, 5
TANAKA, SUZUKI = 101, 102

assert raw(f'CREATE DATABASE {database}', db='postgres').returncode == 0
try:
    for file in ['tests/db/login-id-fixture.sql',
                 'supabase/migrations/20261026100000_password_change_logs.sql',
                 'supabase/migrations/20261107000000_login_id_management.sql',
                 'supabase/migrations/20261107010000_password_change_logs_forwarded_for.sql',
                 'tests/db/worker-login-fixture.sql',
                 'supabase/migrations/20261107020000_worker_personal_login.sql']:
        apply(file)
    for worker, user in [(1, TANAKA), (2, SUZUKI)]:
        service(f"SELECT link_worker_login('{uid(ADMIN_A)}', {worker}, '{uid(user)}')")
    # 本番の列のうち使うもの（下請けの作業員）
    admin_sql('ALTER TABLE public."Workers" ADD COLUMN IF NOT EXISTS subcontractor_id bigint;'
              'INSERT INTO public."Workers" (id, name, subcontractor_id) VALUES (8, \'下請 八郎\', 1);')

    # 本番にあって fixture にないもの: 入社日・退職日・配置表・system_settings・_leave_weight
    admin_sql('ALTER TABLE public."Workers" ADD COLUMN IF NOT EXISTS "hireDate" date;'
              'CREATE TABLE public.system_settings (id integer PRIMARY KEY);'
              'INSERT INTO public.system_settings (id) VALUES (1);'
              'CREATE TABLE public."Assignments" (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "workerId" bigint,'
              ' "projectId" bigint, date date, title text);'
              "CREATE FUNCTION public._leave_weight(p_title text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$"
              " SELECT CASE p_title WHEN '有給' THEN 1.0 WHEN '振休' THEN 1.0 WHEN '有給(午前)' THEN 0.5"
              " WHEN '有給(午後)' THEN 0.5 ELSE NULL END $$;")
    apply('supabase/migrations/20261214000000_employee_master.sql')
    apply('supabase/migrations/20261214010000_organization_chart.sql')
    MIG = 'supabase/migrations/20261215000000_paid_leave_grants.sql'
    apply(MIG)

    def rerun():
        apply(MIG)
        expect(admin_sql("SELECT count(*) FROM pg_proc WHERE proname = 'get_paid_leave_balances'"), '1', 'function once')
    check('マイグレーションは2回流しても失敗しない', rerun)

    def grant(worker, date, days, source='auto', status='confirmed', note=None, extra='', user=OFFICE, fail=None):
        note_sql = 'NULL' if note is None else f"'{note}'"
        return run(f"SELECT save_paid_leave_grant({worker}, '{date}', {days}, '{source}', '{status}', NULL, {note_sql}{extra})",
                   user, fail=fail)

    def grant_checks():
        # 田中(1): 2024-04-01 に 10 日（期限は 2 年後の前日）、2025-04-01 に 11 日
        grant(1, '2024-04-01', 10)
        grant(1, '2025-04-01', 11)
        expect(admin_sql("SELECT expires_on FROM paid_leave_grants WHERE worker_id = 1 AND grant_date = '2024-04-01'"),
               '2026-03-31', 'default expiry')
        # 同じ日の付与は 2 回できない
        grant(1, '2024-04-01', 10, fail='もう記録されています')
        # 外すとき・手で追加するときは理由が要る
        grant(1, '2026-04-01', 12, status='excluded', fail='外すときは理由')
        grant(1, '2026-04-01', 12, status='excluded', note='出勤率 8 割未満')
        grant(2, '2025-01-01', 3, source='manual', fail='理由を入れて')
        # 0.5 日単位・下請けは不可・使う前の日数は移行だけ
        grant(2, '2025-01-01', 2.3, source='migration', fail='0.5 日単位')
        grant(8, '2025-01-01', 10, fail='下請けの作業員')
        grant(2, '2025-01-01', 10, source='other', fail='付与の種類')
        grant(2, '2025-01-01', 10, extra=", '2024-12-31'", fail='有効期限は付与日より後')
        grant(2, '2025-01-01', 10, extra=', NULL, 2', fail='移行のときだけ')
        # 鈴木(2): 移行。残り 8 日、期限 2026-12-31、使う前に 3 日取った
        grant(2, '2025-01-01', 8, source='migration', extra=", '2026-12-31', 3")
        # 作業員は付与できない
        grant(2, '2025-06-01', 1, source='manual', note='x', user=TANAKA, fail='事務・管理者だけ')
    check('付与の確定（理由・単位・重複・権限）', grant_checks)

    def balance(sql_args, user=OFFICE, fail=None):
        return run(f"SELECT coalesce(string_agg(grant_date || ':' || remaining_days || ':' || state, ',' ORDER BY grant_date), '')"
                   f" FROM get_paid_leave_balances({sql_args})", user, fail=fail)

    def balance_checks():
        # 2026-01-15 時点: どちらも使える。除外した付与は出ない
        expect(balance("1, '2026-01-15'"), '2024-04-01:10.0:active,2025-04-01:11.0:active', 'tanaka')
        # 2026-04-01 時点: 最初の付与は時効
        expect(balance("1, '2026-04-01'"), '2024-04-01:10.0:expired,2025-04-01:11.0:active', 'expired')
        # 手での修正: 理由が要る・マイナスにはできない・反映される
        gid = admin_sql("SELECT id FROM paid_leave_grants WHERE worker_id = 1 AND grant_date = '2025-04-01'")
        run(f"SELECT add_paid_leave_adjustment({gid}, -1, '')", OFFICE, fail='理由を入れて')
        run(f"SELECT add_paid_leave_adjustment({gid}, -20, '誤り')", OFFICE, fail='マイナス')
        run(f"SELECT add_paid_leave_adjustment({gid}, -1.5, '買い取り')", OFFICE)
        expect(balance("1, '2026-01-15'"), '2024-04-01:10.0:active,2025-04-01:9.5:active', 'adjusted')
        run(f"SELECT add_paid_leave_adjustment({gid}, 1, 'x')", TANAKA, fail='事務・管理者だけ')
        # 退職日以後は退職で消えた扱い
        admin_sql('UPDATE "Workers" SET resignation_date = \'2026-02-01\' WHERE id = 2')
        expect(balance("2, '2026-01-31'"), '2025-01-01:8.0:active', 'before resign')
        expect(balance("2, '2026-02-01'"), '2025-01-01:8.0:resigned', 'resigned')
        # 退職より前に期限が来た分は時効（2024-04-01 付与分は 2026-03-31 まで）
        admin_sql('UPDATE "Workers" SET resignation_date = \'2026-06-30\' WHERE id = 1')
        expect(balance("1, '2026-07-01'"), '2024-04-01:10.0:expired,2025-04-01:9.5:resigned', 'expired before resign')
        admin_sql('UPDATE "Workers" SET resignation_date = NULL WHERE id IN (1, 2)')
        # 本人は自分の分だけ（省くと自分）。他人は見られない
        expect(balance("NULL, '2026-01-15'", TANAKA), '2024-04-01:10.0:active,2025-04-01:9.5:active', 'self')
        balance("2, '2026-01-15'", TANAKA, fail='他の社員の有給')
        run('SELECT * FROM get_paid_leave_balances()', role='anon', fail='permission denied')
    check('残日数（時効・修正・退職・本人だけ）', balance_checks)

    def obligation_checks():
        def ob(on):
            return run("SELECT coalesce(string_agg(worker_id || ':' || grant_date || ':' || taken_days || ':' || shortfall_days, ','"
                       f" ORDER BY worker_id), '') FROM get_paid_leave_obligations('{on}')", OFFICE)
        # 2025-06-01: 田中は 2025-04-01 の付与（11 日）の期間。鈴木は 8 日の移行なので対象外
        expect(ob('2025-06-01'), '1:2025-04-01:0.0:5.0', 'tanaka only')
        # 10 日以上の移行なら使う前の日数を数える
        grant(4, '2025-01-01', 12, source='migration', extra=", NULL, 3")
        expect(ob('2025-06-01'), '1:2025-04-01:0.0:5.0,4:2025-01-01:3.0:2.0', 'with pre taken')
        # 期間の終わりの次の日には出ない
        expect(ob('2026-01-01'), '1:2025-04-01:0.0:5.0', 'period ends')
        run("SELECT * FROM get_paid_leave_obligations()", TANAKA, fail='事務・管理者だけ')
    check('年 5 日の取得義務', obligation_checks)

    def count_checks():
        admin_sql("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES"
                  " (1, NULL, '2025-05-01', '有給'), (1, NULL, '2025-05-02', '有給(午前)'),"
                  " (1, NULL, '2025-05-03', '振休'), (1, 10, '2025-05-04', '有給'), (1, NULL, '2026-05-01', '有給')")
        expect(run("SELECT count_assignment_paid_leave_days(1, '2025-04-01', '2026-03-31')", OFFICE), '1.5', 'count')
        run("SELECT count_assignment_paid_leave_days(1, '2025-04-01', '2026-03-31')", TANAKA, fail='事務・管理者だけ')
    check('配置表から数えた有給の日数（移行の案）', count_checks)

    def rls_checks():
        expect(run('SELECT count(*) FROM paid_leave_grants', OFFICE), '5', 'office reads all')
        expect(run('SELECT count(*) FROM paid_leave_grants', TANAKA), '3', 'worker reads own')
        expect(run('SELECT count(*) FROM paid_leave_adjustments', TANAKA), '1', 'worker reads own adjustments')
        expect(run('SELECT count(*) FROM paid_leave_adjustments', SUZUKI), '0', 'other worker')
        run("INSERT INTO paid_leave_grants (worker_id, grant_date, expires_on, days, source, status)"
            " VALUES (1, '2030-01-01', '2031-12-31', 10, 'manual', 'confirmed')", OFFICE, fail='permission denied')
        run("UPDATE paid_leave_grants SET days = 99", OFFICE, fail='permission denied')
        expect(admin_sql('SELECT paid_leave_obligation_alert_months FROM system_settings WHERE id = 1'), '3', 'setting default')
    check('RLS（読むのは本人と事務・管理者、書くのは RPC だけ）', rls_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
