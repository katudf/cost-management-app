"""Run paid leave feed (docs/specs/paid-leave.md §15) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-leave-feed-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-leave-range-db.py, then applies the request form and feed migrations.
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
database = 'leave_feed_test_' + uuid.uuid4().hex[:12]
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

    # 出す前の分: お知らせのマイグレーションより前に、田中の 1 日を申請して 2 段とも承認しておく
    run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 20, '[{\"title\": \"有給\"}]'::jsonb)", TANAKA)
    old = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 ORDER BY id DESC LIMIT 1")
    run(f"SELECT decide_paid_leave({old}, 'approved', NULL)", SUZUKI)
    run(f"SELECT decide_paid_leave({old}, 'approved', NULL)", GORO)
    # 31 日より前に入れて決まった申請は作り直さない
    run("SELECT save_worker_day_leave(2, '鈴木 次郎', _today_jst() + 25, '[{\"title\": \"有給\"}]'::jsonb)", SUZUKI)
    ancient = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 2 ORDER BY id DESC LIMIT 1")
    run(f"SELECT withdraw_paid_leave({ancient})", SUZUKI)
    admin_sql(f"UPDATE paid_leave_requests SET created_at = now() - interval '40 days', decided_at = now() - interval '35 days' WHERE id = {ancient}")

    FEED = 'supabase/migrations/20261221000000_leave_feed.sql'
    apply(FEED)
    goro = admin_sql('SELECT btrim(name) FROM "Workers" WHERE id = 5')

    def events(where='true'):
        return admin_sql("SELECT coalesce(string_agg(e.request_id || ':' || e.kind || ':' || coalesce(e.decided_by_worker_id::text, '-'),"
                         f" ',' ORDER BY e.id), '') FROM paid_leave_events e WHERE {where}")

    def last_id():
        return admin_sql('SELECT coalesce(max(id), 0) FROM paid_leave_events')

    def backfill_checks():
        expect(events(), f'{old}:requested:-,{old}:approved:5', 'backfilled')
        apply(FEED)
        expect(events(), f'{old}:requested:-,{old}:approved:5', 'rerun does not duplicate')
        expect(admin_sql("SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_paid_leave_requests_log_event'"), '1', 'trigger once')
    check('出す前の分は最近 30 日だけ作り、2 回流しても増えない', backfill_checks)

    def single_checks():
        before = last_id()
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 30, '[{\"title\": \"有給(午前)\"}]'::jsonb)", TANAKA)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 ORDER BY id DESC LIMIT 1")
        expect(events(f'id > {before}'), f'{rid}:requested:-', 'requested')
        run(f"SELECT decide_paid_leave({rid}, 'approved', NULL)", SUZUKI)
        expect(events(f'id > {before}'), f'{rid}:requested:-', '1st step is not an event')
        run(f"SELECT decide_paid_leave({rid}, 'approved', NULL)", GORO)
        expect(events(f'id > {before}'), f'{rid}:requested:-,{rid}:approved:5', 'approved by last step')
        run(f"SELECT cancel_paid_leave({rid}, '予定変更')", OFFICE)
        expect(events(f'id > {before}'), f'{rid}:requested:-,{rid}:approved:5,{rid}:cancelled:-', 'cancelled')
        # 却下（1 段目）と取り下げ
        run("SELECT save_worker_day_leave(2, '鈴木 次郎', _today_jst() + 31, '[{\"title\": \"有給\"}]'::jsonb)", SUZUKI)
        rej = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 2 ORDER BY id DESC LIMIT 1")
        run(f"SELECT decide_paid_leave({rej}, 'rejected', '人手不足')", GORO)
        expect(events(f'request_id = {rej}'), f'{rej}:requested:-,{rej}:rejected:5', 'rejected')
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 32, '[{\"title\": \"有給\"}]'::jsonb)", TANAKA)
        wd = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 ORDER BY id DESC LIMIT 1")
        run(f"SELECT withdraw_paid_leave({wd})", TANAKA)
        expect(events(f'request_id = {wd}'), f'{wd}:requested:-,{wd}:withdrawn:-', 'withdrawn')
    check('申請・最後の段の許可・却下・取り下げ・取り消しを 1 行ずつ記録する（1 段目だけの許可は記録しない）', single_checks)

    def office_checks():
        jimu = admin_sql('SELECT name FROM "Workers" WHERE id = 6')
        run(f"SELECT save_worker_day_leave(6, '{jimu}', _today_jst() + 22, '[{{\"title\": \"有給\"}}]'::jsonb)", OFFICE)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 6 ORDER BY id DESC LIMIT 1")
        # 事務の担当者が社員（7）につながっていても、代わりに決めたときは名字を出さない
        service(f"SELECT link_worker_login('{uid(ADMIN_A)}', 7, '{uid(OFFICE)}')")
        expect(run("SELECT current_employee_id()", OFFICE), '7', 'office is an employee')
        run(f"SELECT decide_paid_leave({rid}, 'approved', NULL)", OFFICE)
        expect(admin_sql(f"SELECT decided_by_worker_id FROM paid_leave_request_steps WHERE request_id = {rid}"), '7', 'step keeps the employee')
        expect(events(f'request_id = {rid}'), f'{rid}:requested:-,{rid}:approved:-', 'office decision has no worker')
    check('承認者のいない申請を事務が決めたときは、社員につながった事務でも決めた社員を空にする（画面は「事務所」）', office_checks)

    def group_checks():
        before = last_id()
        days = "ARRAY[_today_jst() + 40, _today_jst() + 41, _today_jst() + 43]::date[]"
        gid = run(f"SELECT save_worker_leave_range(1, '田中 太郎', {days})->>'group_id'", TANAKA)
        expect(admin_sql(f"SELECT count(*) || ':' || count(DISTINCT occurred_at) FROM paid_leave_events WHERE id > {before}"), '3:1', 'same time')
        run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", GORO)
        expect(admin_sql(f"SELECT count(*) || ':' || count(DISTINCT occurred_at) || ':' || min(decided_by_worker_id) FROM paid_leave_events"
                         f" WHERE id > {before} AND kind = 'approved'"), '3:1:5', 'approved together')
    check('まとめて入れた・まとめて決めた申請は同じ時刻で記録する（画面で 1 件にまとめる）', group_checks)

    def restore_checks():
        ins = "INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (6, NULL, _today_jst() + 50, '有給')"
        run(ins, OFFICE)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 6 ORDER BY id DESC LIMIT 1")
        run(f"SELECT decide_paid_leave({rid}, 'approved', NULL)", OFFICE)
        run("DELETE FROM \"Assignments\" WHERE \"workerId\" = 6 AND date = _today_jst() + 50", OFFICE)
        expect(events(f'request_id = {rid}'), f'{rid}:requested:-,{rid}:approved:-,{rid}:cancelled:-', 'cancelled by removal')
        run(ins, OFFICE)
        expect(events(f'request_id = {rid}'), f'{rid}:requested:-,{rid}:approved:-', 'restore removes the cancel event')
    check('配置表の「元に戻す」は、戻した取り消しの記録を消す', restore_checks)

    def read_checks():
        office = run("SELECT count(*) || ':' || count(*) FILTER (WHERE worker_name IS NOT NULL)"
                     " FROM get_paid_leave_feed(30)", OFFICE)
        total = admin_sql("SELECT count(*) FROM paid_leave_events")
        expect(office, f'{total}:{total}', 'office reads all with names')
        expect(run(f"SELECT decided_by_name FROM get_paid_leave_feed(30) WHERE request_id = {old} AND kind = 'approved'", OFFICE), goro, 'decider name')
        expect(run("SELECT count(*) FROM get_paid_leave_feed(30)", TANAKA), '0', 'worker sees nothing')
        expect(run("SELECT count(*) FROM get_paid_leave_feed(30)", GENBA), '0', 'shared login sees nothing')
        admin_sql(f"UPDATE paid_leave_events SET occurred_at = now() - interval '31 days' WHERE request_id = {old}")
        expect(run(f"SELECT count(*) FROM get_paid_leave_feed(30) WHERE request_id = {old}", OFFICE), '0', 'older than 30 days hidden')
        expect(admin_sql(f"SELECT count(*) FROM paid_leave_events WHERE request_id = {old}"), '2', 'but kept')
        run("INSERT INTO paid_leave_events (request_id, kind) VALUES (1, 'requested')", OFFICE, fail='permission denied')
        fn = 'get_paid_leave_feed(integer)'
        expect(admin_sql(f"SELECT has_function_privilege('anon', 'public.{fn}', 'EXECUTE')"), 'f', 'anon')
        expect(admin_sql(f"SELECT has_function_privilege('authenticated', 'public.{fn}', 'EXECUTE')"), 't', 'authenticated')
    check('読めるのは事務・管理者だけ。30 日より前は出さないが消さない。表に直接は書けない', read_checks)

    DELETE_MIG = 'supabase/migrations/20261221010000_leave_feed_delete.sql'
    apply(DELETE_MIG)
    apply(DELETE_MIG)

    def delete_checks():
        ids = admin_sql(f"SELECT string_agg(id::text, ',' ORDER BY id) FROM paid_leave_events WHERE request_id = {old}")
        arr = f"ARRAY[{ids}]::bigint[]"
        run(f"SELECT delete_paid_leave_events({arr})", OFFICE, fail='システム管理者だけ')
        run(f"SELECT delete_paid_leave_events({arr})", ADMIN_A, fail='システム管理者だけ')
        run(f"SELECT delete_paid_leave_events({arr})", TANAKA, fail='システム管理者だけ')
        before = admin_sql("SELECT count(*) FROM paid_leave_events")
        expect(run(f"SELECT delete_paid_leave_events({arr})", SYSADMIN), '2', 'system admin deletes')
        expect(admin_sql("SELECT count(*) FROM paid_leave_events"), str(int(before) - 2), 'only those')
        expect(admin_sql(f"SELECT count(*) FROM paid_leave_requests WHERE id = {old}"), '1', 'request kept')
        expect(run("SELECT delete_paid_leave_events(NULL)", SYSADMIN), '0', 'empty')
        fn = 'delete_paid_leave_events(bigint[])'
        expect(admin_sql(f"SELECT has_function_privilege('anon', 'public.{fn}', 'EXECUTE')"), 'f', 'anon')
    check('お知らせを消せるのはシステム管理者だけ（管理者・事務は断る）。申請そのものは残る', delete_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
