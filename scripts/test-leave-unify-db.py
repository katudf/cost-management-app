"""Run leave entry unification (docs/specs/paid-leave.md §11) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-leave-unify-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-worker-login-db.py (login-id + worker-login fixtures),
then applies employee master, organization chart and both paid leave migrations.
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
database = 'leave_unify_test_' + uuid.uuid4().hex[:12]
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

    # 本番にあって fixture にないもの（配置表・休みの共通部品は最小の代役）
    admin_sql('ALTER TABLE public."Workers" ADD COLUMN IF NOT EXISTS "hireDate" date;'
              'CREATE TABLE public.system_settings (id integer PRIMARY KEY); INSERT INTO public.system_settings (id) VALUES (1);'
              'CREATE TABLE public."Assignments" (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "workerId" bigint,'
              ' "projectId" bigint, "projectTaskId" bigint, date date, title text, assignment_order bigint, substitute_for_date date);'
              'ALTER TABLE public."Assignments" ENABLE ROW LEVEL SECURITY;'
              "CREATE POLICY assignments_office ON public.\"Assignments\" TO authenticated USING (is_office_or_admin()) WITH CHECK (is_office_or_admin());"
              'GRANT SELECT, INSERT, UPDATE, DELETE ON public."Assignments" TO authenticated;'
              "CREATE FUNCTION public._leave_weight(p_title text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$"
              " SELECT CASE p_title WHEN '有給' THEN 1.0 WHEN '振休' THEN 1.0 WHEN '有給(午前)' THEN 0.5 WHEN '有給(午後)' THEN 0.5"
              " WHEN '振休(午前)' THEN 0.5 WHEN '振休(午後)' THEN 0.5 ELSE NULL END $$;"
              "CREATE FUNCTION public._leave_part(p_title text) RETURNS text LANGUAGE sql IMMUTABLE AS $$"
              " SELECT CASE WHEN p_title IN ('有給','振休') THEN 'full' WHEN p_title IN ('有給(午前)','振休(午前)') THEN 'am'"
              " WHEN p_title IN ('有給(午後)','振休(午後)') THEN 'pm' END $$;"
              'CREATE FUNCTION public._is_non_working_day(date) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;')
    # 2 段目の承認者（五郎）にもログインを付ける
    GORO = 105  # fixture の予備のログイン
    service(f"SELECT link_worker_login('{uid(ADMIN_A)}', 5, '{uid(GORO)}')")
    for mig in ['20261214000000_employee_master.sql', '20261214010000_organization_chart.sql',
                '20261215000000_paid_leave_grants.sql']:
        apply('supabase/migrations/' + mig)
    MIG = 'supabase/migrations/20261215010000_paid_leave_requests.sql'
    apply(MIG)
    apply('supabase/migrations/20261216000000_paid_leave_delete_manual.sql')
    UNIFY = 'supabase/migrations/20261218000000_leave_unify.sql'
    apply(UNIFY)

    def rerun():
        apply(UNIFY)
        apply(UNIFY)
        expect(admin_sql("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_sync_paid_leave_from_assignment'"), '1', 'trigger once')
    check('マイグレーションは2回流しても失敗しない', rerun)
    expect(admin_sql("SELECT paid_leave_requests_start_on = _today_jst() FROM system_settings WHERE id = 1"), 't', 'start date set')
    # テストでは過去の日も申請にするため、始めた日を 30 日前にする（古い記録の扱いは最後に確かめる）
    admin_sql("UPDATE system_settings SET paid_leave_requests_start_on = _today_jst() - 30 WHERE id = 1")

    # 組織: 工事部（部長=五郎 5）＞ 第1課（課長=鈴木 2）。田中 1・鈴木 2 は第1課。事務兼 6 は所属なし
    admin_sql("INSERT INTO departments (name, head_worker_id) VALUES ('工事部', 5);"
              "INSERT INTO departments (name, parent_id, head_worker_id) SELECT '第1課', id, 2 FROM departments WHERE name = '工事部';"
              "UPDATE \"Workers\" SET department_id = (SELECT id FROM departments WHERE name = '第1課') WHERE id IN (1, 2);"
              "UPDATE \"Workers\" SET department_id = (SELECT id FROM departments WHERE name = '工事部') WHERE id = 5;")
    # 付与: 田中は古い 3 日（先に期限）と新しい 10 日、鈴木は 1 日、事務兼は 5 日
    for w, start, end, days in [(1, -400, 300, 3), (1, -100, 600, 10), (2, -100, 600, 1), (6, -100, 600, 5)]:
        run(f"SELECT save_paid_leave_grant({w}, _today_jst() + {start}, {days}, 'manual', 'confirmed', NULL, 'テスト', _today_jst() + {end})", OFFICE)

    def req_of(where):
        return admin_sql(f"SELECT status || ':' || source || ':' || coalesce(reason, '-') || ':' || coalesce(requested_by_name, '-')"
                         f" || ':' || insufficient_balance FROM paid_leave_requests WHERE {where} ORDER BY id DESC LIMIT 1")

    def save(worker, name, offset, titles, user, reason=None, fail=None):
        entries = ','.join('{"title": "%s"}' % t for t in titles)
        r = 'NULL' if reason is None else f"'{reason}'"
        return run(f"SELECT jsonb_array_length(save_worker_day_leave({worker}, '{name}', _today_jst() + ({offset}), '[{entries}]'::jsonb, {r}))",
                   user, fail=fail)

    def reason_checks():
        save(1, '田中 太郎', 10, ['有給'], TANAKA, reason='旅行')
        expect(req_of("worker_id = 1 AND leave_date = _today_jst() + 10"), 'pending:daily_report:旅行:田中 太郎:false', 'own')
        # 理由は取引の中だけ: 次の保存（理由なし）には付かない
        save(1, '田中 太郎', 11, ['有給(午前)'], TANAKA)
        expect(req_of("worker_id = 1 AND leave_date = _today_jst() + 11"), 'pending:daily_report:-:田中 太郎:false', 'no reason')
        # 理由を渡さない 4 つの引数の呼び方も使える
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 12, '[]'::jsonb)", TANAKA)
    check('理由が申請に付き、入れた人の名前が残る', reason_checks)

    def proxy_checks():
        office_name = admin_sql(f"SELECT name FROM office_staff WHERE auth_user_id = '{uid(OFFICE)}'")
        save(2, '鈴木 次郎', -3, ['有給(午後)'], OFFICE, reason='代わりに')
        expect(req_of("worker_id = 2 AND leave_date = _today_jst() - 3"), f'pending:admin:代わりに:{office_name}:false', 'proxy')
        q = run(f"SELECT requested_by_name FROM get_paid_leave_approval_queue() WHERE worker_id = 2 AND leave_date = _today_jst() - 3", GORO)
        expect(q, office_name, 'queue shows requester')
    check('代理で入れた申請は「事務所から」で、承認者に入れた人の名前が見える', proxy_checks)

    def balance_checks():
        # 鈴木は 1 日。上の午後 0.5 日が承認待ちなので、使える残りは 0.5 日
        save(2, '鈴木 次郎', 5, ['有給'], SUZUKI, fail='有給の残りが足りません')
        save(2, '鈴木 次郎', 0, ['有給'], SUZUKI, fail='有給の残りが足りません')
        expect(save(2, '鈴木 次郎', 5, ['有給(午前)'], SUZUKI), '1', 'half fits')
        # 過去の日は足りなくても入れられ、残り不足の印が付く
        expect(save(2, '鈴木 次郎', -5, ['有給'], SUZUKI), '1', 'past saved')
        expect(req_of("worker_id = 2 AND leave_date = _today_jst() - 5"), 'pending:daily_report:-:鈴木 次郎:true', 'past insufficient')
        # 振休は残りに関係なく入る
        expect(save(2, '鈴木 次郎', 6, ['振休'], SUZUKI, fail='振替元'), '', 'substitute needs source')
        # 同じ日の午前を終日に変える: 元の午前を取り下げてから数えるので、0.5 + 0.5 = 1 日分は空かない（残り 0）
        save(2, '鈴木 次郎', 5, ['有給'], SUZUKI, fail='有給の残りが足りません')
        expect(admin_sql("SELECT count(*) FROM \"Assignments\" WHERE \"workerId\" = 2 AND date = _today_jst() + 5"), '1', 'rolled back')
    check('今日以後の有給は残りが足りなければ止め、過去の日は止めない', balance_checks)

    def range_checks():
        save(1, '田中 太郎', -61, ['有給'], TANAKA, fail='事務所に連絡してください')
        save(1, '田中 太郎', 366, ['有給'], TANAKA, fail='事務所に連絡してください')
        expect(save(1, '田中 太郎', -60, ['振休'], TANAKA, fail='振替元'), '', 'edge -60 passes range')
        # 事務所（代理入力）は制限しない
        expect(save(1, '田中 太郎', -61, ['有給'], OFFICE), '1', 'office past')
        expect(save(1, '田中 太郎', 366, ['有給(午後)'], OFFICE), '1', 'office far future')
    check('作業員本人は過去 60 日〜1 年先だけ。事務所は制限しない', range_checks)

    def approved_checks():
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() + 10")
        run(f"SELECT decide_paid_leave({rid}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO)
        # 前日までは本人が変えられる（取り消して新しい承認待ち）
        expect(save(1, '田中 太郎', 10, ['有給(午前)'], TANAKA), '1', 'change approved future')
        expect(admin_sql(f"SELECT status FROM paid_leave_requests WHERE id = {rid}"), 'cancelled', 'old cancelled')
        # 当日の承認済みは本人は消せない
        save(1, '田中 太郎', 0, ['有給(午後)'], OFFICE)
        rid2 = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() AND status = 'pending'")
        run(f"SELECT decide_paid_leave({rid2}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid2}, 'approved')", GORO)
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst(), '[]'::jsonb)", TANAKA, fail='取得日以後は取り消せません')
        expect(save(1, '田中 太郎', 0, ['有給(午後)'], TANAKA), '1', 'unchanged save ok')
    check('承認済みは前日まで本人が変えられ、当日以後は変えられない', approved_checks)

    def viewer_checks():
        # 閲覧の担当者（8）を社員 6（事務兼）につなぐ。自分の分だけ入れられ、日付の範囲は作業員と同じ
        VIEWER = 8
        # 権限の列を守るトリガーを通さずに、テスト用につなぐ
        admin_sql(f"SET session_replication_role = replica; UPDATE office_staff SET worker_id = NULL WHERE worker_id = 6;"
                  f"UPDATE office_staff SET auth_user_id = '{uid(VIEWER)}', worker_id = 6 WHERE id = 8")
        name6 = admin_sql('SELECT name FROM "Workers" WHERE id = 6')
        expect(save(6, name6, 7, ['有給(午前)'], VIEWER, reason='通院'), '1', 'viewer own')
        expect(req_of("worker_id = 6 AND leave_date = _today_jst() + 7"), f'pending:daily_report:通院:削除用:false', 'viewer request')
        save(1, '田中 太郎', 8, ['有給'], VIEWER, fail='休みを登録する権限がありません')
        save(6, name6, -61, ['有給'], VIEWER, fail='事務所に連絡してください')
    check('社員につながった閲覧の担当者は、自分の休みだけ入れられる', viewer_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
