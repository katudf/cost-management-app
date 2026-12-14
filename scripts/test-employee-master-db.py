"""Run employee master (docs/specs/employee-master.md) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-employee-master-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-worker-login-db.py (login-id + worker-login fixtures),
then applies supabase/migrations/20261214000000_employee_master.sql.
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
database = 'employee_master_test_' + uuid.uuid4().hex[:12]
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

    MIG = 'supabase/migrations/20261214000000_employee_master.sql'
    apply(MIG)

    def rerun():
        apply(MIG)
        expect(admin_sql("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_protect_office_staff_worker_id'"), '1', 'trigger once')
    check('マイグレーションは2回流しても失敗しない', rerun)

    def employment_checks():
        run("UPDATE \"Workers\" SET employment_type = 'regular' WHERE id = 1", ADMIN_A)
        run("UPDATE \"Workers\" SET employment_type = 'temp' WHERE id = 2", ADMIN_A, fail='workers_employment_type_check')
        run("UPDATE \"Workers\" SET employment_type = 'part_time' WHERE id = 2", ADMIN_A, fail='workers_part_time_weekly_days_check')
        run("UPDATE \"Workers\" SET employment_type = 'part_time', weekly_work_days = 3, weekly_work_hours = 18 WHERE id = 2", ADMIN_A)
        run("UPDATE \"Workers\" SET weekly_work_days = 8 WHERE id = 2", ADMIN_A, fail='workers_weekly_work_days_range_check')
        run("UPDATE \"Workers\" SET employment_type = 'regular' WHERE id = 8", ADMIN_A, fail='workers_employment_type_subcontractor_check')
        expect(admin_sql('SELECT paid_leave_eligible, on_leave_of_absence FROM "Workers" WHERE id = 5'), 't|f', 'defaults')
    check('雇用区分の制約（値・パートの所定日数・範囲・下請け）', employment_checks)

    def link_checks():
        # 事務は自分の行でもつなげない（上長の社員につなぐと上長として承認できてしまうため）
        run('UPDATE office_staff SET worker_id = 6 WHERE id = 4', OFFICE, fail='管理者だけ')
        # 管理者がつなぐ
        run('UPDATE office_staff SET worker_id = 6 WHERE id = 4', ADMIN_A)
        expect(admin_sql('SELECT worker_id FROM office_staff WHERE id = 4'), '6', 'admin linked office')
        # 作業員画面のログインがある社員は、別のログインの担当者にはつなげない
        run('UPDATE office_staff SET worker_id = 1 WHERE id = 6', ADMIN_A, fail='別のログイン')
        # 名前など worker_id 以外の更新は、事務でも自分の行なら今までどおり通る
        run("UPDATE office_staff SET name = '事務さん' WHERE id = 4", OFFICE)
        # 同じ社員に2人はつなげない
        run('UPDATE office_staff SET worker_id = 6 WHERE id = 6', ADMIN_A, fail='office_staff_worker_id_key')
        # 共有アカウント・管理用アカウントはつなげない
        run('UPDATE office_staff SET worker_id = 5 WHERE id = 5', ADMIN_A, fail='office_staff_worker_id_role_check')
        # 下請けの作業員はつなげない
        run('UPDATE office_staff SET worker_id = 8 WHERE id = 6', ADMIN_A, fail='下請けの作業員は担当者につなげません')
        # 社員を消したら NULL に戻る
        admin_sql('UPDATE office_staff SET worker_id = 7 WHERE id = 7')
        admin_sql('DELETE FROM "Workers" WHERE id = 7')
        expect(admin_sql('SELECT worker_id IS NULL FROM office_staff WHERE id = 7'), 't', 'set null on delete')
    check('office_staff.worker_id のつなぎ方の制約', link_checks)

    def office_can_delete_linked_worker():
        # 事務がつながった社員を消しても、外部キーの SET NULL がトリガーで止まらない
        run('UPDATE office_staff SET worker_id = 5 WHERE id = 7', ADMIN_A)
        run('DELETE FROM "Workers" WHERE id = 5', OFFICE)
        expect(admin_sql('SELECT worker_id IS NULL FROM office_staff WHERE id = 7'), 't', 'office delete set null')
    check('事務がつながった社員を削除できる', office_can_delete_linked_worker)

    def staff_with_worker_login():
        # 担当者B（uid 3）と同じログインの作業員 9 がいる（担当者兼作業員）
        admin_sql("BEGIN; SELECT set_config('app.bypass_worker_protect_trigger', 'on', true); "
                  "INSERT INTO \"Workers\" (id, name, auth_user_id) VALUES (9, '兼務 九', '" + uid(3) + "'), (10, '別人 十', NULL); COMMIT;")
        # 同じログインの作業員以外にはつなげない
        run('UPDATE office_staff SET worker_id = 10 WHERE id = 3', ADMIN_A, fail='その社員にしかつなげません')
        run('UPDATE office_staff SET worker_id = 9 WHERE id = 3', ADMIN_A)
        expect(admin_sql('SELECT worker_id FROM office_staff WHERE id = 3'), '9', 'staff-cum-worker linked')
    check('担当者兼作業員は同じログインの作業員にだけつなげる', staff_with_worker_login)

    def viewer_cannot_link():
        admin_sql("BEGIN; SELECT set_config('app.bypass_staff_protect_trigger', 'on', true); "
                  "INSERT INTO auth.users (id, email, encrypted_password) VALUES ('" + uid(9) + "', 'viewer@login.invalid', 'x'); "
                  "INSERT INTO office_staff (id, name, auth_user_id, role) VALUES (9, '閲覧', '" + uid(9) + "', 'viewer'); COMMIT;")
        run('UPDATE office_staff SET worker_id = 5 WHERE id = 9', 9, fail='管理者だけ')
        # 名前など、worker_id 以外の自分の行の更新は今までどおり通る
        run("UPDATE office_staff SET name = '閲覧さん' WHERE id = 9", 9)
    check('閲覧の担当者は自分の行でも社員につなぎ替えられない', viewer_cannot_link)

    def employee_id_checks():
        # 担当者（事務）→ worker_id の社員
        expect(run('SELECT current_employee_id()', OFFICE), '6', 'office staff')
        # 作業員の個人アカウント → 本人
        expect(run('SELECT current_employee_id()', TANAKA), '1', 'personal worker')
        # つながっていない担当者 → NULL
        expect(run('SELECT current_employee_id() IS NULL', ADMIN_A), 't', 'unlinked staff')
        # 共有アカウント → NULL
        expect(run('SELECT current_employee_id() IS NULL', GENBA), 't', 'shared account')
        # 担当者が退職した社員につながっている → NULL
        admin_sql('UPDATE office_staff SET worker_id = 3 WHERE id = 2')
        expect(run('SELECT current_employee_id() IS NULL', ADMIN_A), 't', 'resigned employee')
        # 未ログイン（anon）は呼べない
        run('SELECT current_employee_id()', role='anon', fail='permission denied')
    check('current_employee_id() の判定', employee_id_checks)

    def relogin_clears_link():
        # ログインのなかった担当者に初めてログインを発行しても、つながりは残る
        admin_sql('UPDATE office_staff SET worker_id = 10 WHERE id = 6')
        admin_sql("BEGIN; SELECT set_config('app.bypass_staff_protect_trigger', 'on', true); "
                  "INSERT INTO auth.users (id, email, encrypted_password) VALUES ('" + uid(11) + "', 'new6@login.invalid', 'x'); "
                  "UPDATE office_staff SET auth_user_id = '" + uid(11) + "' WHERE id = 6; COMMIT;")
        expect(admin_sql('SELECT worker_id FROM office_staff WHERE id = 6'), '10', 'first login keeps link')
        # 別のログインに付け替えたら、つないだ社員を外す（行を別の人に使い回したとき）
        admin_sql("BEGIN; SELECT set_config('app.bypass_staff_protect_trigger', 'on', true); "
                  "UPDATE office_staff SET auth_user_id = '" + uid(7) + "' WHERE id = 4; COMMIT;")
        expect(admin_sql('SELECT worker_id IS NULL FROM office_staff WHERE id = 4'), 't', 'relogin clears link')
    check('担当者のログインを付け替えたら社員のつながりを外す', relogin_clears_link)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
