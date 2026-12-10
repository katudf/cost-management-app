"""Run certification expiry LINE WORKS digest (docs/roadmap.md P1-9) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-cert-expiry-digest-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-lineworks-notifications-db.py (fixtures + approval notifications with pg_net / pg_cron
stubs), adds WorkerCertifications and the columns the digest reads, then applies
supabase/migrations/20261210090000_cert_expiry_lineworks_digest.sql.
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
database = 'cert_expiry_digest_test_' + uuid.uuid4().hex[:12]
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
# 土台: test-site-manager-overtime-db.py と同じ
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
admin_sql('ALTER TABLE public."Projects" ADD COLUMN IF NOT EXISTS travel_minutes integer, '
          'ADD COLUMN IF NOT EXISTS work_start_allowed_time time')
apply('supabase/migrations/20261202000000_site_manager_overtime_approval.sql')

# ---------------------------------------------------------
# 通知のトリガーが読む表（本番の列のうち使うものだけ）と、pg_net / pg_cron の代わり
# ---------------------------------------------------------
admin_sql('''
ALTER TABLE public."Projects" ADD COLUMN IF NOT EXISTS short_name text;
ALTER TABLE public."Workers" ADD COLUMN IF NOT EXISTS lineworks_user_id text;
ALTER TABLE public."OvertimeApprovals"
  ADD COLUMN IF NOT EXISTS reason text,
  ADD COLUMN IF NOT EXISTS requested_early_hours numeric NOT NULL DEFAULT 0;
CREATE TABLE public.system_settings (id integer PRIMARY KEY, lineworks_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz DEFAULT now());
INSERT INTO public.system_settings (id, lineworks_enabled) VALUES (1, true);
CREATE TABLE public."Customers" (id bigint PRIMARY KEY, name text);
INSERT INTO public."Customers" VALUES (1, '山田建設');
CREATE TABLE public.estimates (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, estimate_number text NOT NULL, title text NOT NULL,
  customer_id bigint NOT NULL, staff_id integer, approver_staff_id integer, status text NOT NULL DEFAULT 'draft',
  returned_reason text, deleted_at timestamptz);
-- 承認が要る早出（20261130000000 の _unapproved_early_total）の代わり。日報の代わりに表から読む
CREATE TABLE public.test_unapproved_early (project_id bigint, worker_name text, date date, hours numeric);
CREATE FUNCTION public._unapproved_early_total(p_project_id bigint, p_worker_name text, p_date date) RETURNS numeric
  LANGUAGE sql STABLE AS $$ SELECT coalesce(sum(hours), 0) FROM public.test_unapproved_early
    WHERE project_id = p_project_id AND worker_name = p_worker_name AND date = p_date $$;
CREATE SCHEMA net;
CREATE TABLE net.calls (id serial PRIMARY KEY, url text, headers jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', params jsonb DEFAULT '{}',
  headers jsonb DEFAULT '{}', timeout_milliseconds integer DEFAULT 5000) RETURNS bigint
  LANGUAGE sql AS $$ INSERT INTO net.calls (url, headers) VALUES (url, headers) RETURNING id::bigint $$;
CREATE SCHEMA cron;
CREATE TABLE cron.jobs (name text PRIMARY KEY, schedule text, command text);
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint
  LANGUAGE sql AS $$ INSERT INTO cron.jobs VALUES (job_name, schedule, command)
    ON CONFLICT (name) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command RETURNING 1::bigint $$;
''')

MIG = 'supabase/migrations/20261202010000_lineworks_approval_notifications.sql'
mig_sql = (root / MIG).read_text(encoding='utf-8')
mig_sql = '\n'.join(line for line in mig_sql.splitlines() if not line.startswith('CREATE EXTENSION'))


def apply_mig():
    result = raw(mig_sql)
    assert result.returncode == 0, result.stderr


check('approval notifications migration applies', apply_mig)


def outbox(after):
    if admin_sql(f'SELECT count(*) FROM notification_outbox WHERE id > {after}') == '0':
        return []
    return admin_sql(f"SELECT kind || '>' || recipient_type || ':' || recipient_id FROM notification_outbox "
                     f"WHERE id > {after} ORDER BY id").split('\n')


def last_id():
    return int(admin_sql('SELECT coalesce(max(id), 0) FROM notification_outbox'))


def calls():
    return int(admin_sql('SELECT count(*) FROM net.calls'))

# ---------------------------------------------------------
# 資格の表（本番の列のうち使うもの。expiryDate は本番の型が分からないので text にして、読めない値も試す）
# ---------------------------------------------------------
admin_sql('''
CREATE TABLE public."WorkerCertifications" (
  id bigint PRIMARY KEY, "workerId" bigint, name text, "expiryDate" text);
''')

CERT_MIG = 'supabase/migrations/20261210090000_cert_expiry_lineworks_digest.sql'
cert_sql = (root / CERT_MIG).read_text(encoding='utf-8')


def apply_cert_mig():
    result = raw(cert_sql)
    assert result.returncode == 0, result.stderr


check('cert expiry migration applies', apply_cert_mig)
check('cert expiry migration is re-runnable', apply_cert_mig)
check('cron job is registered (1st of month 0:00 UTC = 9:00 JST)', lambda: expect(
    admin_sql("SELECT schedule || ' ' || command FROM cron.jobs WHERE name = 'cert-expiry-digest'"),
    '0 0 1 * *  SELECT public._enqueue_cert_expiry_digest();', 'job'))
check('existing kinds are still accepted', lambda: admin_sql(
    "BEGIN; INSERT INTO notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message) "
    "VALUES ('estimate_pending', 'estimates', 1, 'staff', 2, 'x'); ROLLBACK;"))
check('unknown kinds are still rejected', lambda: admin_sql(
    "INSERT INTO notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message) "
    "VALUES ('nope', 't', 1, 'staff', 2, 'x')", fail='notification_outbox_kind_check'))


def parse_dates():
    expect(admin_sql("SELECT concat_ws(',', _try_parse_date('2026-12-10'), _try_parse_date('2026/1/5'), "
                     "_try_parse_date('2026-12-10T09:00:00'), coalesce(_try_parse_date('2026-02-30')::text, 'null'), "
                     "coalesce(_try_parse_date('未定')::text, 'null'), coalesce(_try_parse_date(NULL)::text, 'null'))"),
           '2026-12-10,2026-01-05,2026-12-10,null,null,null', 'parse')


check('_try_parse_date reads dates and returns NULL otherwise', parse_dates)

# 宛先: 管理者A（2）は自分の ID、事務（4）は ID なし→紐づく作業員の ID、管理者B（3）は ID なし→積まない、
# システム（1）・閲覧（8）は役割が違うので積まない、未発行の事務（6）は自分の ID
admin_sql("UPDATE office_staff SET lineworks_user_id = NULL")
admin_sql("UPDATE office_staff SET lineworks_user_id = 'lw-admin-a' WHERE id = 2")
admin_sql("UPDATE office_staff SET lineworks_user_id = 'lw-sys' WHERE id = 1")
admin_sql("UPDATE office_staff SET lineworks_user_id = 'lw-viewer' WHERE id = 8")
admin_sql("UPDATE office_staff SET lineworks_user_id = 'lw-office6' WHERE id = 6")
admin_sql("UPDATE \"Workers\" SET lineworks_user_id = NULL")
# 事務（4）を、作業員 田中（1、ログイン紐付け済み）と同じログインにする
admin_sql("BEGIN; SELECT set_config('app.bypass_staff_protect_trigger', 'on', true); "
          f"UPDATE office_staff SET auth_user_id = '{uid(TANAKA)}' WHERE id = 4; COMMIT;")
admin_sql("UPDATE \"Workers\" SET lineworks_user_id = 'lw-office4-worker' WHERE id = 1")

TODAY = '2026-12-10'
# 作業員 1 田中（在籍）、2 鈴木（在籍）、3 退職（今日退職）、4 予定（退職予定日が先）、6 事務兼（協力業者にする）
admin_sql("UPDATE \"Workers\" SET resignation_date = '2026-12-10' WHERE id = 3")
admin_sql("UPDATE \"Workers\" SET resignation_date = '2027-03-31' WHERE id = 4")
admin_sql("UPDATE \"Workers\" SET subcontractor_id = 9 WHERE id = 6")
admin_sql('''
INSERT INTO "WorkerCertifications" VALUES
  (11, 1, '玉掛け', '2026-11-30'),          -- 期限切れ
  (12, 1, '足場の組立て等作業主任者', '2027-01-15'), -- あと 36 日
  (13, 1, '職長教育', '2027-02-09'),        -- 61 日後 → 対象外
  (14, 2, '', '2027/02/08'),               -- 60 日後（境界）・名前なし
  (15, 2, '有機溶剤', '2026-12-10'),        -- 今日まで
  (16, 2, '高所作業車', NULL),              -- 期限なし
  (17, 2, '研削といし', '未定'),            -- 読めない
  (31, 3, '玉掛け', '2026-12-20'),          -- 退職済み → 除く
  (41, 4, '玉掛け', '2026-12-20'),          -- 退職予定 → 含む
  (61, 6, '玉掛け', '2026-12-20');          -- 協力業者 → 除く
''')


def digest_routes_and_message():
    start, c0 = last_id(), calls()
    expect(admin_sql(f"SELECT _enqueue_cert_expiry_digest('{TODAY}')"), '3', 'enqueued')
    expect(outbox(start), ['cert_expiry>staff:2', 'cert_expiry>staff:4', 'cert_expiry>staff:6'], 'recipients')
    expect(calls() - c0, 1, 'kick once')
    expect(admin_sql(f"SELECT DISTINCT source_table || ':' || source_id FROM notification_outbox WHERE id > {start}"),
           'WorkerCertifications:202612', 'source')
    msg = admin_sql(f"SELECT message FROM notification_outbox WHERE id > {start} ORDER BY id LIMIT 1")
    lines = msg.split('\n')
    expect(lines[:2], ['【資格の期限のお知らせ】', '期限切れ 1 件・60 日以内に期限 4 件'], 'head')
    expect(lines[2:7], [
        '・田中 太郎 玉掛け 2026/11/30（期限切れ）',
        '・鈴木 次郎 有機溶剤 2026/12/10（今日まで）',
        '・予定 四郎 玉掛け 2026/12/20（あと 10 日）',
        '・田中 太郎 足場の組立て等作業主任者 2027/01/15（あと 36 日）',
        '・鈴木 次郎 （名称なし） 2027/02/08（あと 60 日）',
    ], 'lines')
    assert '資格管理' in lines[-1], msg


check('毎月の一覧を、ID の分かる事務・管理者にだけ積む（退職者・協力業者・期限なしは除く）', digest_routes_and_message)


def same_month_once():
    start = last_id()
    expect(admin_sql(f"SELECT _enqueue_cert_expiry_digest('2026-12-25')"), '0', 'same month')
    expect(outbox(start), [], 'nothing more')


check('同じ月に 2 回呼ばれても積まない', same_month_once)


def disabled_settings():
    start = last_id()
    admin_sql('UPDATE system_settings SET lineworks_notify_cert_expiry = false')
    expect(admin_sql("SELECT _enqueue_cert_expiry_digest('2027-01-01')"), '0', 'kind off')
    admin_sql('UPDATE system_settings SET lineworks_notify_cert_expiry = true, lineworks_enabled = false')
    expect(admin_sql("SELECT _enqueue_cert_expiry_digest('2027-01-01')"), '0', 'all off')
    admin_sql('UPDATE system_settings SET lineworks_enabled = true')
    expect(outbox(start), [], 'nothing')


check('種類の設定・全体の設定が OFF なら積まない', disabled_settings)


def nothing_due():
    start = last_id()
    expect(admin_sql("SELECT _enqueue_cert_expiry_digest('2020-01-01')"), '0', 'none due')
    expect(outbox(start), [], 'nothing')


check('該当する資格が無い月は積まない', nothing_due)


def long_list_is_cut():
    admin_sql("INSERT INTO \"WorkerCertifications\" SELECT 1000 + g, 1, '長い名前の資格その' || g, '2027-01-20' "
              "FROM generate_series(1, 60) g")
    start = last_id()
    expect(admin_sql("SELECT _enqueue_cert_expiry_digest('2027-01-01')"), '3', 'next month')
    msg = admin_sql(f"SELECT message FROM notification_outbox WHERE id > {start} ORDER BY id LIMIT 1")
    assert len(msg) <= 800, len(msg)
    assert 'ほか ' in msg and msg.rstrip().endswith('から確認・更新してください。'), msg
    admin_sql('DELETE FROM "WorkerCertifications" WHERE id > 1000')


check('件数が多いときは 800 文字に収め、残りは「ほか N 件」にする', long_list_is_cut)


def not_callable_from_app():
    run("SELECT _enqueue_cert_expiry_digest()", user=ADMIN_A, fail='permission denied')


check('画面（authenticated）からは呼べない', not_callable_from_app)

print(f'{len(passed)} cert expiry digest DB regressions passed; isolated database: {database}')
