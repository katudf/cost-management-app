"""Run organization chart (docs/specs/organization-chart.md) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-employee-master-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-worker-login-db.py (login-id + worker-login fixtures),
then applies 20261214000000_employee_master.sql and 20261214010000_organization_chart.sql.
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
database = 'organization_chart_test_' + uuid.uuid4().hex[:12]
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

    apply('supabase/migrations/20261214000000_employee_master.sql')
    MIG = 'supabase/migrations/20261214010000_organization_chart.sql'
    apply(MIG)

    def rerun():
        apply(MIG)
        expect(admin_sql("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_check_department_integrity'"), '1', 'trigger once')
    check('マイグレーションは2回流しても失敗しない', rerun)

    # 社員（Workers）: 1 田中 / 2 鈴木 / 3 退職 / 4 予定 / 5 未発行 / 6 事務兼 / 7 削除用 / 8 下請け
    # 工事部（部長=4 予定 四郎）＞ 第1課（課長=2 鈴木）。田中・未発行は第1課、鈴木も第1課、予定は工事部
    def build_tree():
        run("INSERT INTO departments (name, head_worker_id, head_title) VALUES ('工事部', 4, '部長')", OFFICE)
        run("INSERT INTO departments (name, parent_id, head_worker_id, head_title) "
            "SELECT '第1課', id, 2, '課長' FROM departments WHERE name = '工事部'", OFFICE)
        run("UPDATE \"Workers\" SET department_id = (SELECT id FROM departments WHERE name = '第1課') WHERE id IN (1, 2, 5)", OFFICE)
        run("UPDATE \"Workers\" SET department_id = (SELECT id FROM departments WHERE name = '工事部') WHERE id = 4", OFFICE)
    check('事務が部署と所属を作れる', build_tree)

    def chain(worker):
        return run("SELECT coalesce(string_agg(step || ':' || approver_worker_id, ',' ORDER BY step), '') "
                   f"FROM resolve_approval_chain({worker})", OFFICE)

    def chain_checks():
        expect(chain(1), '1:2,2:4', 'worker -> 課長 -> 部長')
        expect(chain(2), '1:4', '課長 skips self')
        expect(chain(4), '', '部長 at top has none')
        expect(chain(6), '', 'no department')
        # 課長が空席なら部長だけ
        admin_sql("UPDATE departments SET head_worker_id = NULL WHERE name = '第1課'")
        expect(chain(1), '1:4', 'vacant head skipped')
        # 退職した部署長は飛ばす
        admin_sql("UPDATE departments SET head_worker_id = 3 WHERE name = '第1課'")
        expect(chain(1), '1:4', 'resigned head skipped')
        # 同じ人が続けて部署長なら 1 回だけ
        admin_sql("UPDATE departments SET head_worker_id = 4 WHERE name = '第1課'")
        expect(chain(1), '1:4', 'same head once')
        admin_sql("UPDATE departments SET head_worker_id = 2 WHERE name = '第1課'")
        # 作業員アカウントでも呼べる（自分の承認者の表示用）。anon は呼べない
        expect(run('SELECT count(*) FROM resolve_approval_chain(1)', TANAKA), '2', 'worker can call')
        # 作業員は他の社員の承認者は見られない
        run('SELECT * FROM resolve_approval_chain(2)', TANAKA, fail='他の社員の承認者')
        run('SELECT * FROM resolve_approval_chain(1)', role='anon', fail='permission denied')
    check('承認者のたどり方（設計書 §3 の例）', chain_checks)

    def integrity_checks():
        top = admin_sql("SELECT id FROM departments WHERE name = '工事部'")
        sub = admin_sql("SELECT id FROM departments WHERE name = '第1課'")
        # 自分の下の部署を親にはできない
        run(f'UPDATE departments SET parent_id = {sub} WHERE id = {top}', OFFICE, fail='循環')
        # 下に部署がある部署・所属者がいる部署は廃止できない
        run(f'UPDATE departments SET is_active = false WHERE id = {top}', OFFICE, fail='下に部署がある')
        run(f'UPDATE departments SET is_active = false WHERE id = {sub}', OFFICE, fail='所属している社員')
        # 退職者だけなら廃止できる。廃止した部署には所属させられない・下に置けない
        run("INSERT INTO departments (name) VALUES ('旧部署')", OFFICE)
        old = admin_sql("SELECT id FROM departments WHERE name = '旧部署'")
        admin_sql(f'UPDATE "Workers" SET department_id = {old} WHERE id = 3')
        run(f'UPDATE departments SET is_active = false WHERE id = {old}', OFFICE)
        run(f'UPDATE "Workers" SET department_id = {old} WHERE id = 6', OFFICE, fail='廃止した部署には')
        run(f"INSERT INTO departments (name, parent_id) VALUES ('子', {old})", OFFICE, fail='廃止した部署の下')
        # 下請けは部署長にも所属にもできない
        run(f'UPDATE departments SET head_worker_id = 8 WHERE id = {top}', OFFICE, fail='下請けの作業員は部署長')
        run(f'UPDATE "Workers" SET department_id = {top} WHERE id = 8', OFFICE, fail='workers_department_subcontractor_check')
        # 親が廃止済みでも、親を変えない更新（名前の変更）はできる
        run(f"INSERT INTO departments (name, parent_id) VALUES ('孫', {sub})", OFFICE)
        grand = admin_sql("SELECT id FROM departments WHERE name = '孫'")
        run(f'UPDATE departments SET is_active = false WHERE id = {grand}', OFFICE)
        admin_sql(f"UPDATE departments SET is_active = true WHERE id = {old}")
        admin_sql(f"INSERT INTO departments (name, parent_id, head_worker_id) VALUES ('旧部署の課', {old}, 7)")
        under = admin_sql("SELECT id FROM departments WHERE name = '旧部署の課'")
        admin_sql(f'UPDATE departments SET is_active = false WHERE id = {under}')
        admin_sql(f'UPDATE departments SET is_active = false WHERE id = {old}')
        run(f"UPDATE departments SET name = '旧部署の課（改）' WHERE id = {under}", OFFICE)
        # その部署長の社員を消すと SET NULL が走るが、失敗しない
        admin_sql('DELETE FROM "Workers" WHERE id = 7')
        expect(admin_sql(f'SELECT head_worker_id IS NULL FROM departments WHERE id = {under}'), 't', 'head set null')
        # 使われている部署は消せない
        run(f'DELETE FROM departments WHERE id = {sub}', OFFICE, fail='violates foreign key')
    check('部署の整合性（循環・廃止・下請け・削除）', integrity_checks)

    def permission_checks():
        # 作業員は読めるが書けない
        expect(run('SELECT count(*) > 0 FROM departments', TANAKA), 't', 'worker reads')
        run("INSERT INTO departments (name) VALUES ('勝手')", TANAKA, fail='row-level security')
        expect(run("UPDATE departments SET name = 'x' RETURNING id", TANAKA), '', 'worker cannot update')
        # 履歴は事務・管理者だけが読める
        expect(run('SELECT count(*) > 0 FROM organization_change_logs', OFFICE), 't', 'office reads logs')
        expect(run('SELECT count(*) FROM organization_change_logs', TANAKA), '0', 'worker cannot read logs')
        run("INSERT INTO organization_change_logs (target_type, target_id, action) VALUES ('worker', 1, 'update')", OFFICE,
            fail='permission denied')
    check('部署の書き込みは事務・管理者だけ、履歴は読むだけ', permission_checks)

    def log_checks():
        expect(run("SELECT count(*) FROM organization_change_logs WHERE target_type = 'worker' AND target_id = 1", OFFICE), '1', 'worker move logged')
        expect(run("SELECT changed_by::text FROM organization_change_logs WHERE target_type = 'worker' AND target_id = 1", OFFICE),
               uid(OFFICE), 'changed_by')
        expect(run("SELECT count(*) FROM organization_change_logs WHERE target_type = 'department' AND action = 'insert'", OFFICE), '5', 'dept inserts')
    check('部署と所属の変更が履歴に残る', log_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
