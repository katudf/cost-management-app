"""Run paid leave request form (docs/specs/paid-leave.md §13) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-leave-range-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-leave-range-db.py, then applies the request form migration.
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
database = 'leave_form_test_' + uuid.uuid4().hex[:12]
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
    # 通知の土台（本番の 20261202010000 は pg_net・pg_cron が要るので、表と積む関数・cron だけ代役を置く）
    admin_sql("ALTER TABLE public.\"Workers\" ADD COLUMN IF NOT EXISTS lineworks_user_id text;"
              "ALTER TABLE public.office_staff ADD COLUMN IF NOT EXISTS lineworks_user_id text;"
              "CREATE TABLE public.notification_outbox (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL,"
              " source_table text NOT NULL, source_id bigint NOT NULL, recipient_type text NOT NULL, recipient_id bigint NOT NULL,"
              " message text NOT NULL, status text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now());"
              "CREATE FUNCTION public._enqueue_notification(p_kind text, p_source_table text, p_source_id bigint,"
              " p_recipient_type text, p_recipient_id bigint, p_message text) RETURNS void LANGUAGE sql SECURITY DEFINER"
              " SET search_path = public AS $$ INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type,"
              " recipient_id, message) VALUES (p_kind, p_source_table, p_source_id, p_recipient_type, p_recipient_id, left(p_message, 800)); $$;"
              "CREATE SCHEMA cron; CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text, schedule text, command text);"
              "CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS"
              " $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid $$;"
              "CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;")
    for mig in ['20261214000000_employee_master.sql', '20261214010000_organization_chart.sql',
                '20261215000000_paid_leave_grants.sql']:
        apply('supabase/migrations/' + mig)
    MIG = 'supabase/migrations/20261215010000_paid_leave_requests.sql'
    apply(MIG)
    apply('supabase/migrations/20261216000000_paid_leave_delete_manual.sql')
    admin_sql("ALTER TABLE public.system_settings ADD COLUMN IF NOT EXISTS lineworks_enabled boolean NOT NULL DEFAULT true,"
              " ADD COLUMN IF NOT EXISTS lineworks_notify_approval_pending boolean NOT NULL DEFAULT true,"
              " ADD COLUMN IF NOT EXISTS lineworks_notify_approval_result boolean NOT NULL DEFAULT true")
    NOTIFY = 'supabase/migrations/20261217000000_paid_leave_notifications.sql'
    apply(NOTIFY)
    # 宛先: 鈴木は LINE WORKS の ID あり。五郎は社員に ID がなく、同じログインの担当者に ID がある。事務（担当者 4）に ID あり
    admin_sql("UPDATE \"Workers\" SET lineworks_user_id = 'lw-suzuki' WHERE id = 2;"
              "UPDATE office_staff SET lineworks_user_id = 'lw-office' WHERE id = 4;"
              f"INSERT INTO office_staff (id, name, auth_user_id, role, lineworks_user_id) VALUES (9, '五郎', '{uid(105)}', 'worker', 'lw-goro')")

    def rerun():
        apply(MIG)
        expect(admin_sql("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_sync_paid_leave_from_assignment'"), '1', 'trigger once')
    check('マイグレーションは2回流しても失敗しない', rerun)

    def rerun_notify():
        apply(NOTIFY)
        expect(admin_sql("SELECT count(*) FROM cron.job WHERE jobname = 'paid-leave-reminder'"), '1', 'cron once')
    check('通知のマイグレーションも2回流しても失敗しない', rerun_notify)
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

    # 休みの入り口の統合と、連続した休み（このテストの対象）
    apply('supabase/migrations/20261218000000_leave_unify.sql')
    RANGE = 'supabase/migrations/20261219000000_leave_range.sql'
    apply(RANGE)
    # 会社の休みはテスト用の表で決める（日曜の扱いはテストの日によって変わるため）
    admin_sql("CREATE TABLE public.test_holidays (date date PRIMARY KEY);"
              "CREATE OR REPLACE FUNCTION public._is_non_working_day(p date) RETURNS boolean LANGUAGE sql STABLE AS"
              " $$ SELECT EXISTS (SELECT 1 FROM public.test_holidays h WHERE h.date = p) $$;")

    def rerun_range():
        apply(RANGE)
        apply(RANGE)
        expect(admin_sql("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_paid_leave_requests_set_group'"), '1', 'trigger once')
    check('連続した休みのマイグレーションは2回流しても失敗しない', rerun_range)

    FORM = 'supabase/migrations/20261220000000_leave_request_form.sql'
    apply(FORM)
    apply(FORM)

    # 田中の 1 日。鈴木（課長）と五郎（部長）が承認
    run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 20, '[{\"title\": \"有給\"}]'::jsonb)", TANAKA)
    rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 ORDER BY id DESC LIMIT 1")
    run(f"SELECT decide_paid_leave({rid}, 'approved', NULL)", SUZUKI)
    run(f"SELECT decide_paid_leave({rid}, 'approved', NULL)", GORO)
    # 事務兼（所属なし）の 1 日は承認者がおらず、事務が代わりに承認
    jimu = admin_sql('SELECT name FROM "Workers" WHERE id = 6')
    run(f"SELECT save_worker_day_leave(6, '{jimu}', _today_jst() + 22, '[{{\"title\": \"有給\"}}]'::jsonb)", OFFICE)
    proxy = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 6 ORDER BY id DESC LIMIT 1")
    run(f"SELECT decide_paid_leave({proxy}, 'approved', NULL)", OFFICE)
    # 鈴木の半日（承認待ち）
    run("SELECT save_worker_day_leave(2, '鈴木 次郎', _today_jst() + 21, '[{\"title\": \"有給(午後)\"}]'::jsonb)", SUZUKI)
    other = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 2 ORDER BY id DESC LIMIT 1")

    def form(user, ids):
        return run("SELECT coalesce(string_agg(concat_ws('|', request_id, worker_name, department_id IS NOT NULL, step,"
                   " coalesce(decided_by_name, '-')), ',' ORDER BY request_id, step), '')"
                   f" FROM get_paid_leave_form_data(ARRAY[{','.join(ids)}]::bigint[])", user)

    def office_checks():
        goro = admin_sql('SELECT btrim(name) FROM "Workers" WHERE id = 5')
        expect(form(OFFICE, [rid]), f"{rid}|田中 太郎|t|1|鈴木 次郎,{rid}|田中 太郎|t|2|{goro}", 'office sees names')
        staff = admin_sql("SELECT btrim(name) FROM office_staff WHERE id = 4")
        expect(form(OFFICE, [proxy]).split('|')[2:], ['f', '1', staff], 'proxy decided by office staff')
        expect(form(OFFICE, [other]).split('|')[-1], '-', 'pending step has no name')
    check('事務は申請者の所属と段ごとに決めた人（事務所の担当者名を含む）を読める', office_checks)

    def self_checks():
        expect(form(TANAKA, [rid, other]).split(',')[0].split('|')[1], '田中 太郎', 'own request')
        expect(f'{other}|' in form(TANAKA, [rid, other]), False, 'other worker hidden')
        expect(form(SUZUKI, [rid]).split(',')[0].split('|')[1], '田中 太郎', 'approver reads the request it can see')
        expect(form(GENBA, [rid]), '', 'shared login sees nothing')
    check('作業員は自分の申請と自分が承認者の申請だけ読める（共有ログインには返さない）', self_checks)

    def grant_checks():
        fn = 'get_paid_leave_form_data(bigint[])'
        expect(admin_sql(f"SELECT has_function_privilege('anon', 'public.{fn}', 'EXECUTE')"), 'f', 'anon')
        expect(admin_sql(f"SELECT has_function_privilege('authenticated', 'public.{fn}', 'EXECUTE')"), 't', 'authenticated')
    check('RPC は authenticated だけ', grant_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
