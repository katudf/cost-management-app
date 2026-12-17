"""Run range leave request (docs/specs/paid-leave.md §12) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-leave-range-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-paid-leave-notify-db.py, then applies the leave unify and range migrations.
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
database = 'leave_range_test_' + uuid.uuid4().hex[:12]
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

    def days(*offsets):
        return 'ARRAY[' + ','.join(f'_today_jst() + ({o})' for o in offsets) + ']::date[]'

    def save_range(worker, name, offsets, user, reason=None, fail=None):
        r = 'NULL' if reason is None else f"'{reason}'"
        return run(f"SELECT save_worker_leave_range({worker}, '{name}', {days(*offsets)}, {r})->>'group_id'", user, fail=fail)

    def notices(where):
        return admin_sql("SELECT coalesce(string_agg(kind || '>' || recipient_type || ':' || recipient_id, ',' ORDER BY id), '')"
                         f" FROM notification_outbox WHERE {where}")

    def last_notice():
        return admin_sql('SELECT max(id) FROM notification_outbox') or '0'

    def group_status(gid):
        return admin_sql("SELECT string_agg(status || coalesce('@' || current_step, ''), ',' ORDER BY leave_date)"
                         f" FROM paid_leave_requests WHERE group_id = '{gid}'")

    state = {}

    def save_checks():
        before = last_notice()
        admin_sql("INSERT INTO test_holidays VALUES (_today_jst() + 22)")
        # 会社の休み・31 日を超える期間・本人の範囲外・すでに休みの入った日は止める
        save_range(1, '田中 太郎', [20, 21, 22], TANAKA, fail='会社の休みです')
        save_range(1, '田中 太郎', [20, 51], TANAKA, fail='31 日まで')
        save_range(1, '田中 太郎', [365, 366], TANAKA, fail='事務所に連絡してください')
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 25, '[{\"title\": \"有給(午前)\"}]'::jsonb)", TANAKA)
        save_range(1, '田中 太郎', [24, 25], TANAKA, fail='もう休みが入っています')
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 25, '[]'::jsonb)", TANAKA)
        expect(admin_sql('SELECT count(*) FROM "Assignments" WHERE "workerId" = 1 AND date = _today_jst() + 24'), '0', 'rolled back')
        before = last_notice()
        gid = save_range(1, '田中 太郎', [20, 21, 23, 24], TANAKA, reason='帰省')
        state['g1'] = gid
        expect(group_status(gid), 'pending@1,pending@1,pending@1,pending@1', 'four pending')
        expect(admin_sql(f"SELECT count(DISTINCT reason) || ':' || min(reason) || ':' || min(source) FROM paid_leave_requests WHERE group_id = '{gid}'"),
               '1:帰省:daily_report', 'reason and source')
        expect(admin_sql('SELECT count(*) FROM "Assignments" WHERE "workerId" = 1 AND title = \'有給\' AND date BETWEEN _today_jst() + 20 AND _today_jst() + 24'),
               '4', 'four rows')
        # 承認者（鈴木）へは 1 通だけ
        expect(notices(f'id > {before}'), 'paid_leave_pending>worker:2', 'one pending notice')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE id > {before}")
        assert '〜' in msg and '（4 日）' in msg and '期間でまとめて申請' in msg and '理由: 帰省' in msg and '1/2 段目' in msg, msg
        # 1 日だけならまとめ番号を付けず、今と同じ 1 日の通知
        before = last_notice()
        expect(save_range(1, '田中 太郎', [30], TANAKA), '', 'single day has no group')
        expect(notices(f'id > {before}'), 'paid_leave_pending>worker:2', 'single pending notice')
        assert '期間で' not in admin_sql(f"SELECT message FROM notification_outbox WHERE id > {before}")
        expect(run("SELECT count(*) FROM get_paid_leave_approval_queue() WHERE group_id IS NOT NULL", SUZUKI), '4', 'queue has group')
    check('期間でまとめて入れると、まとめ番号の付いた 1 日 1 件の承認待ちになり、承認者への通知は 1 通', save_checks)

    def balance_checks():
        # 鈴木は 1 日。今日以後の 2 日は入らず、1 日も残らない
        save_range(2, '鈴木 次郎', [3, 4], SUZUKI, fail='使える残りは 1 日です')
        expect(admin_sql('SELECT count(*) FROM "Assignments" WHERE "workerId" = 2'), '0', 'nothing saved')
        # 過去の日は止めず、残り不足の印を付ける
        gid = save_range(2, '鈴木 次郎', [-5, -4, -3], SUZUKI)
        expect(admin_sql(f"SELECT string_agg(insufficient_balance::text, ',' ORDER BY leave_date) FROM paid_leave_requests WHERE group_id = '{gid}'"),
               'false,true,true', 'past insufficient flags')
        # 事務所の代理は本人の日付の範囲に縛られない（31 日の上限は同じ）
        gid = save_range(6, admin_sql('SELECT name FROM "Workers" WHERE id = 6'), [400, 401], OFFICE)
        expect(admin_sql(f"SELECT min(source) FROM paid_leave_requests WHERE group_id = '{gid}'"), 'admin', 'proxy source')
        save_range(6, admin_sql('SELECT name FROM "Workers" WHERE id = 6'), [410, 450], OFFICE, fail='31 日まで')
        # 個人の作業員がほかの人を指定しても、本人の分になる（1 日の保存と同じ）
        gid = save_range(2, '鈴木 次郎', [60, 61], TANAKA)
        expect(admin_sql(f"SELECT min(worker_id) || ':' || max(worker_id) FROM paid_leave_requests WHERE group_id = '{gid}'"), '1:1', 'forced to self')
        run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')", TANAKA)
    check('残りは今日以後の合計で確かめ、足りなければ 1 日も入れない。代理は日付の範囲に縛られない', balance_checks)

    def decide_checks():
        gid = state['g1']
        # 申請した本人・段の違う人は決められない
        run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", TANAKA, fail='あなたが決められる承認待ちはありません')
        run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", GORO, fail='あなたが決められる承認待ちはありません')
        before = last_notice()
        expect(run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", SUZUKI), '{"pending": 4, "approved": 0, "rejected": 0}', 'step 1')
        expect(group_status(gid), 'pending@2,pending@2,pending@2,pending@2', 'all at step 2')
        expect(notices(f'id > {before}'), 'paid_leave_pending>staff:9', 'one notice to step 2')
        before = last_notice()
        expect(run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", GORO), '{"pending": 0, "approved": 4, "rejected": 0}', 'step 2')
        expect(group_status(gid), 'approved,approved,approved,approved', 'all approved')
        expect(notices(f'id > {before}'), 'paid_leave_approved>worker:1', 'one approved notice')
        assert '（4 日）' in admin_sql(f"SELECT message FROM notification_outbox WHERE id > {before}")
        expect(admin_sql(f"SELECT sum(u.days) FROM paid_leave_usages u JOIN paid_leave_requests r ON r.id = u.request_id WHERE r.group_id = '{gid}'"),
               '4.0', 'usages')
    check('まとめて承認すると、段ごとに 1 回で進み、通知は 1 通ずつ', decide_checks)

    def partial_checks():
        gid = save_range(1, '田中 太郎', [40, 41, 42], TANAKA, reason='旅行')
        state['g2'] = gid
        first = admin_sql(f"SELECT id FROM paid_leave_requests WHERE group_id = '{gid}' ORDER BY leave_date LIMIT 1")
        # 1 日だけ決めると、その日の通知は今と同じく 1 件ずつ
        before = last_notice()
        run(f"SELECT decide_paid_leave({first}, 'rejected', '現場が詰まっている')", SUZUKI)
        expect(notices(f'id > {before}'), 'paid_leave_rejected>worker:1', 'per day reject')
        before = last_notice()
        expect(run(f"SELECT decide_paid_leave_group('{gid}', 'rejected', '人手不足')", SUZUKI), '{"pending": 0, "approved": 0, "rejected": 2}', 'rest rejected')
        expect(group_status(gid), 'rejected,rejected,rejected', 'all rejected')
        expect(notices(f'id > {before}'), 'paid_leave_rejected>worker:1', 'one reject notice')
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE id > {before}")
        assert '（2 日）' in msg and '理由: 人手不足' in msg, msg
        expect(admin_sql('SELECT count(*) FROM "Assignments" WHERE "workerId" = 1 AND date BETWEEN _today_jst() + 40 AND _today_jst() + 42'), '0', 'rows removed')
    check('1 日ずつ決めたあとに、残りをまとめて却下できる', partial_checks)

    def cancel_checks():
        gid = state['g1']
        before = last_notice()
        out = run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}', '予定変更')", TANAKA)
        expect(out, '{"cancelled": 4, "withdrawn": 0, "locked_dates": []}', 'cancelled all')
        expect(group_status(gid), 'cancelled,cancelled,cancelled,cancelled', 'status')
        expect(admin_sql('SELECT count(*) FROM "Assignments" WHERE "workerId" = 1 AND date BETWEEN _today_jst() + 20 AND _today_jst() + 24'), '0', 'rows removed')
        # 承認した 2 人へ 1 通ずつ
        expect(notices(f'id > {before}'), 'paid_leave_cancelled>worker:2,paid_leave_cancelled>staff:9', 'cancel notices')
        expect(admin_sql(f"SELECT bool_or(ended_by_removal) || ':' || min(cancel_reason) FROM paid_leave_requests WHERE group_id = '{gid}'"),
               'false:予定変更', 'not restorable')
        # 入れ直すと、元の承認には戻らず新しい承認待ち
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 20, '[{\"title\": \"有給\"}]'::jsonb)", TANAKA)
        expect(admin_sql("SELECT status FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() + 20 ORDER BY id DESC LIMIT 1"),
               'pending', 'fresh request')
        run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')", TANAKA, fail='取りやめられる日はありません')
        run(f"SELECT cancel_paid_leave_group(2, '鈴木 次郎', '{gid}')", SUZUKI, fail='まとまりが見つかりません')
    check('まとめて取りやめると、承認済みは取り消しになり、承認した人へ 1 通ずつ', cancel_checks)

    def withdraw_checks():
        gid = save_range(1, '田中 太郎', [50, 51], TANAKA)
        # 配置表で 1 日だけ消すと、まとまりに知らせていた承認者へその日の取り下げを知らせる
        aid = admin_sql(f"SELECT assignment_id FROM paid_leave_requests WHERE group_id = '{gid}' ORDER BY leave_date LIMIT 1")
        before = last_notice()
        run(f'DELETE FROM "Assignments" WHERE id = {aid}', OFFICE)
        expect(notices(f'id > {before}'), 'paid_leave_withdrawn>worker:2', 'single withdraw notice')
        before = last_notice()
        out = run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')", TANAKA)
        expect(out, '{"cancelled": 0, "withdrawn": 1, "locked_dates": []}', 'withdrawn rest')
        expect(notices(f'id > {before}'), 'paid_leave_withdrawn>worker:2', 'group withdraw notice')
        assert '理由: まとめて取りやめた' in admin_sql(f"SELECT message FROM notification_outbox WHERE id > {before}")
    check('承認待ちをまとめて取りやめると取り下げになり、承認者へ 1 通', withdraw_checks)

    def locked_checks():
        gid = save_range(1, '田中 太郎', [-2, -1, 1, 2], TANAKA)
        run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave_group('{gid}', 'approved')", GORO)
        out = run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')", TANAKA)
        got = admin_sql(f"SELECT jsonb_build_object('cancelled', 2, 'withdrawn', 0, 'locked_dates', jsonb_build_array(_today_jst() - 2, _today_jst() - 1))::text")
        expect(out, got, 'past days locked')
        expect(group_status(gid), 'approved,approved,cancelled,cancelled', 'past kept')
        run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')", TANAKA, fail='当日以後は取りやめられません')
        # 事務所（代理入力）は過ぎた日も取りやめられる
        expect(run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')->>'cancelled'", OFFICE), '2', 'office cancels past')
    check('当日以後の承認済みは本人には取りやめられず、残した日を返す', locked_checks)

    def reminder_checks():
        gid = save_range(1, '田中 太郎', [1, 2, 3], TANAKA)
        before = last_notice()
        expect(admin_sql('SELECT _enqueue_paid_leave_reminders()'), '1', 'one reminder for group')
        got = notices(f'id > {before}')
        assert got.startswith('paid_leave_reminder>worker:2'), got
        msg = admin_sql(f"SELECT message FROM notification_outbox WHERE id > {before} ORDER BY id LIMIT 1")
        assert '明日からの有給' in msg and '（3 日）' in msg, msg
        expect(admin_sql('SELECT _enqueue_paid_leave_reminders()'), '0', 'only once')
        # 2 日目以後の前日にも積まない
        expect(admin_sql('SELECT _enqueue_paid_leave_reminders(_today_jst() + 1)'), '0', 'not on later days')
        run(f"SELECT cancel_paid_leave_group(1, '田中 太郎', '{gid}')", TANAKA)
    check('前日の催促は、まとまりの最初の承認待ちの日の前日に 1 回だけ', reminder_checks)

    def grant_checks():
        for fn in ['save_worker_leave_range(bigint, text, date[], text)', 'decide_paid_leave_group(uuid, text, text)',
                   'cancel_paid_leave_group(bigint, text, uuid, text)']:
            expect(admin_sql(f"SELECT has_function_privilege('anon', 'public.{fn}', 'EXECUTE')"), 'f', fn)
            expect(admin_sql(f"SELECT has_function_privilege('authenticated', 'public.{fn}', 'EXECUTE')"), 't', fn)
        for fn in ['_leave_target_worker(bigint, text)', '_notify_paid_leave_pending_many(bigint[])',
                   '_paid_leave_was_notified(text, bigint)', '_paid_leave_range_text(bigint[])']:
            expect(admin_sql(f"SELECT has_function_privilege('authenticated', 'public.{fn}', 'EXECUTE')"), 'f', fn)
    check('RPC は authenticated だけ、内部の関数はどのロールにも開かない', grant_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
