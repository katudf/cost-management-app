"""Run paid leave phase 3 (LINE WORKS notifications, docs/specs/paid-leave.md §3.11) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-employee-master-db.py --port 55432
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
database = 'paid_leave_notify_test_' + uuid.uuid4().hex[:12]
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

    def req_of(where):
        return admin_sql(f"SELECT id || ':' || status || ':' || coalesce(current_step::text, '-') || ':' || source"
                         f" FROM paid_leave_requests WHERE {where} ORDER BY id DESC LIMIT 1")

    def notices(rid, kind=None):
        where = f"source_table = 'paid_leave_requests' AND source_id = {rid}" + (f" AND kind = '{kind}'" if kind else '')
        return admin_sql(f"SELECT coalesce(string_agg(kind || '>' || recipient_type || ':' || recipient_id, ',' ORDER BY id), '')"
                         f" FROM notification_outbox WHERE {where}")

    state = {}

    def flow_checks():
        rid = run("SELECT request_paid_leave(_today_jst() + 10, 'full', '旅行')", TANAKA)
        state['rid'] = rid
        expect(notices(rid), 'paid_leave_pending>worker:2', 'pending to step 1 (Suzuki)')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE source_id = {rid} ORDER BY id LIMIT 1")
        assert '【有給の承認待ち】' in msg and '田中' in msg and '1/2 段目' in msg and '理由: 旅行' in msg, msg
        run(f"SELECT decide_paid_leave({rid}, 'approved')", SUZUKI)
        expect(notices(rid), 'paid_leave_pending>worker:2,paid_leave_pending>staff:9', 'pending to step 2 via staff fallback')
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO)
        expect(notices(rid, 'paid_leave_approved'), 'paid_leave_approved>worker:1', 'approved to applicant')
        # 本人が取り消す → 承認した 2 人へ
        run(f"SELECT cancel_paid_leave({rid}, '予定変更')", TANAKA)
        expect(notices(rid, 'paid_leave_cancelled'), 'paid_leave_cancelled>worker:2,paid_leave_cancelled>staff:9', 'cancelled to approvers')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE source_id = {rid} AND kind = 'paid_leave_cancelled' LIMIT 1")
        assert '理由: 予定変更' in msg, msg
    check('申請→1 段目→2 段目→承認→本人の取り消し（宛先と担当者の ID への切り替え）', flow_checks)

    def proxy_checks():
        # 所属なしの事務兼（6）に配置表から入れる → 事務・管理者のうち ID のある担当者（4）へ。却下 → 本人へ
        run("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (6, NULL, _today_jst() + 3, '有給')", OFFICE)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 6")
        expect(notices(rid), 'paid_leave_pending>staff:4', 'proxy to office')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE source_id = {rid}")
        assert '承認者なし' in msg and '配置表から（代理）' in msg, msg
        run(f"SELECT decide_paid_leave({rid}, 'rejected', '人手不足')", OFFICE)
        expect(notices(rid, 'paid_leave_rejected'), 'paid_leave_rejected>worker:6', 'rejected to applicant')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE source_id = {rid} AND kind = 'paid_leave_rejected'")
        assert '理由: 人手不足' in msg, msg
    check('承認者なしは事務・管理者へ、却下は本人へ', proxy_checks)

    def office_cancel_checks():
        rid = run("SELECT request_paid_leave(_today_jst() + 20, 'am')", TANAKA)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO)
        run(f"SELECT cancel_paid_leave({rid}, '人員の都合')", OFFICE)
        expect(notices(rid, 'paid_leave_cancelled'), 'paid_leave_cancelled>worker:1', 'office cancel to applicant')
    check('事務・管理者が取り消したときは本人へ', office_cancel_checks)

    def restore_checks():
        save = "SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() - 2, '{}'::jsonb)"
        run(save.format('[{"title": "有給"}]'), TANAKA)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() - 2")
        expect(notices(rid), 'paid_leave_pending>worker:2', 'daily report pending')
        run(save.format('[]'), TANAKA)
        expect(notices(rid), 'paid_leave_pending>worker:2,paid_leave_withdrawn>worker:2', 'withdrawn to approver')
        run(save.format('[{"title": "有給"}]'), TANAKA)
        expect(admin_sql(f"SELECT status FROM paid_leave_requests WHERE id = {rid}"), 'pending', 'restored')
        expect(notices(rid), 'paid_leave_pending>worker:2,paid_leave_withdrawn>worker:2,paid_leave_pending>worker:2',
               'pending again after restore')
    check('承認待ちを消すと承認者へ取り下げ、入れ直すともう一度承認待ち', restore_checks)

    def restore_cancel_checks():
        # 配置表で入れた有給が承認済み → 事務が行を消す（本人へ取り消し）→ 入れ直す（本人へ元に戻した知らせ）
        ins = "INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (1, NULL, _today_jst() + 40, '有給')"
        run(ins, OFFICE)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() + 40")
        run(f"SELECT decide_paid_leave({rid}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO)
        run("DELETE FROM \"Assignments\" WHERE \"workerId\" = 1 AND date = _today_jst() + 40", OFFICE)
        expect(notices(rid, 'paid_leave_cancelled'), 'paid_leave_cancelled>worker:1', 'cancel to applicant')
        run(ins, OFFICE)
        expect(admin_sql(f"SELECT status FROM paid_leave_requests WHERE id = {rid}"), 'approved', 'restored approved')
        expect(notices(rid, 'paid_leave_approved'), 'paid_leave_approved>worker:1,paid_leave_approved>worker:1', 'restore notice')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE source_id = {rid} AND kind = 'paid_leave_approved' ORDER BY id DESC LIMIT 1")
        assert '元に戻しました' in msg, msg

    check('承認済みを消して入れ直すと、取り消しを知らせた相手へ元に戻した知らせ', restore_cancel_checks)

    def withdraw_checks():
        rid = run("SELECT request_paid_leave(_today_jst() + 50, 'pm')", TANAKA)
        run(f"SELECT withdraw_paid_leave({rid})", TANAKA)
        expect(notices(rid), 'paid_leave_pending>worker:2,paid_leave_withdrawn>worker:2', 'self withdraw to approver')
        # 承認待ちを知らせていない申請（通知を始める前の申請など）は、取り下げも送らない
        admin_sql("UPDATE system_settings SET lineworks_enabled = false WHERE id = 1")
        rid2 = run("SELECT request_paid_leave(_today_jst() + 51, 'pm')", TANAKA)
        admin_sql("UPDATE system_settings SET lineworks_enabled = true WHERE id = 1")
        run(f"SELECT withdraw_paid_leave({rid2})", TANAKA)
        expect(notices(rid2), '', 'no withdraw notice without pending notice')
    check('本人の取り下げは承認者へ（承認待ちを知らせていたときだけ）', withdraw_checks)

    def reminder_checks():
        rid = run("SELECT request_paid_leave(_today_jst() + 1, 'pm')", TANAKA)
        expect(admin_sql("SELECT public._enqueue_paid_leave_reminders()"), '1', 'one reminder')
        expect(notices(rid, 'paid_leave_reminder'), 'paid_leave_reminder>worker:2,paid_leave_reminder>staff:4', 'approver and office')
        expect(admin_sql("SELECT public._enqueue_paid_leave_reminders()"), '0', 'only once')
    check('取得日の前日の催促（承認者と事務・管理者へ、1 回だけ）', reminder_checks)

    def switch_checks():
        admin_sql("UPDATE system_settings SET lineworks_notify_approval_pending = false WHERE id = 1")
        rid = run("SELECT request_paid_leave(_today_jst() + 30, 'am')", TANAKA)
        expect(notices(rid), '', 'pending off')
        admin_sql("UPDATE system_settings SET lineworks_notify_approval_pending = true, lineworks_enabled = false WHERE id = 1")
        run(f"SELECT decide_paid_leave({rid}, 'rejected', 'x')", SUZUKI)
        expect(notices(rid), '', 'all off')
        admin_sql("UPDATE system_settings SET lineworks_enabled = true WHERE id = 1")
        run("SELECT public._enqueue_paid_leave_reminders()", TANAKA, fail='permission denied')
    check('通知の ON/OFF に従い、内部の関数は画面から呼べない', switch_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
