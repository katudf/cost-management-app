"""Run LINE WORKS approval notification (docs/specs/lineworks-approval-notifications.md) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-lineworks-notifications-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Builds the same base as scripts/test-site-manager-overtime-db.py (fixtures + M1〜M4 + site manager), adds the
tables the notification triggers read (system_settings / Customers / estimates), stubs pg_net and pg_cron
(net.http_post records the call instead of sending), then applies
supabase/migrations/20261202010000_lineworks_approval_notifications.sql.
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
database = 'lineworks_notify_test_' + uuid.uuid4().hex[:12]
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


check('migration applies', apply_mig)
check('migration is re-runnable', apply_mig)
check('cron jobs are registered once', lambda: expect(
    admin_sql('SELECT string_agg(name, \',\' ORDER BY name) FROM cron.jobs'),
    'lineworks-dispatch-retry,notification-outbox-cleanup', 'jobs'))


def outbox(after):
    return admin_sql(f"SELECT kind || '>' || recipient_type || ':' || recipient_id FROM notification_outbox "
                     f"WHERE id > {after} ORDER BY id").split('\n') if admin_sql(
        f'SELECT count(*) FROM notification_outbox WHERE id > {after}') != '0' else []


def last_id():
    return int(admin_sql('SELECT coalesce(max(id), 0) FROM notification_outbox'))


def calls():
    return int(admin_sql('SELECT count(*) FROM net.calls'))


# 現場A（id 1）: 職長 田中（1）、現場管理者 1 番目 鈴木（2）・2 番目 五郎（5）
admin_sql("UPDATE \"Projects\" SET short_name = 'A棟', site_manager_1_worker_id = 2, site_manager_2_worker_id = 5 WHERE id = 1")


def overtime_pending_routes():
    start, c0 = last_id(), calls()
    # 早出の内訳は、日報の保存では申請を作った「あと」に入る。作った時点の requested_early_hours は 0 のまま
    admin_sql("INSERT INTO test_unapproved_early VALUES (1, '未発行 五郎', '2026-12-01', 1)")
    admin_sql("INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours, requested_early_hours, reason) VALUES "
              "(201, 1, '未発行 五郎', '2026-12-01', 'pending', 2, 0, '足場の撤去'), "   # 管理者 2 番目 → 管理者 1 番目（鈴木）
              "(202, 1, '事務兼 六子', '2026-12-01', 'pending', 1.5, 0, NULL), "        # 作業員 → 職長（田中）
              "(203, 1, '田中 太郎', '2026-12-01', 'pending', 1, 0, NULL), "            # 職長本人 → 送らない（Q5）
              "(204, 1, '鈴木 次郎', '2026-12-01', 'pending', 1, 0, NULL), "            # 管理者 1 番目本人 → 送らない（Q5）
              "(205, 2, '事務兼 六子', '2026-12-01', 'pending', 1, 0, NULL)")           # 職長も管理者もいない現場 → 送らない（Q6）
    expect(outbox(start), ['overtime_pending>worker:2', 'overtime_pending>worker:1'], 'routes')
    expect(calls() - c0, 1, 'kick once per statement')
    msg = admin_sql('SELECT message FROM notification_outbox WHERE source_id = 201')
    for part in ['【残業の承認待ち】', 'A棟 12/1 未発行 五郎', '時間外 2.0 時間（うち早出 1.0 時間）', '理由: 足場の撤去']:
        assert part in msg, (part, msg)
    # Edge Function を呼ぶときは、DB の合言葉をヘッダに付ける
    expect(admin_sql("SELECT (SELECT headers->>'x-dispatch-token' FROM net.calls ORDER BY id DESC LIMIT 1) "
                     "= (SELECT token FROM lineworks_dispatch_token) AND length((SELECT token FROM lineworks_dispatch_token)) = 64"),
           't', 'token header')


check('残業の承認待ちは、振り分けどおりの承認者に 1 回だけ積む', overtime_pending_routes)


def one_kick_per_transaction():
    c0 = calls()
    admin_sql("BEGIN; "
              "INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours) VALUES (206, 1, '事務兼 六子', '2026-12-02', 'pending', 1); "
              "INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours) VALUES (207, 1, '事務兼 六子', '2026-12-03', 'pending', 1); "
              "COMMIT;")
    expect(calls() - c0, 1, 'one kick')


check('1 つのトランザクションで何行積んでも Edge Function は 1 回だけ呼ぶ', one_kick_per_transaction)


def edit_while_pending_is_silent():
    start = last_id()
    admin_sql('UPDATE "OvertimeApprovals" SET requested_hours = 3 WHERE id = 202')
    admin_sql("UPDATE \"OvertimeApprovals\" SET status = 'pending' WHERE id = 202")
    expect(outbox(start), [], 'silent')


check('承認待ちのまま直しても送らない（Q4）', edit_while_pending_is_silent)


def approved_notifies_applicant():
    start = last_id()
    admin_sql("UPDATE \"OvertimeApprovals\" SET status = 'approved', approved_by = '田中 太郎', approved_at = now() WHERE id = 202")
    # 自分で承認（approve_* が確認済みにする）→ 送らない
    admin_sql("UPDATE \"OvertimeApprovals\" SET status = 'approved', approved_by = '田中 太郎', approved_at = now(), acknowledged_at = now() WHERE id = 203")
    expect(outbox(start), ['overtime_approved>worker:6'], 'approved')
    msg = admin_sql('SELECT message FROM notification_outbox WHERE id = (SELECT max(id) FROM notification_outbox)')
    assert '【残業が承認されました】' in msg and '承認: 田中 太郎' in msg, msg


check('承認済みになったら申請した作業員に送る。自分で承認したときは送らない（Q5）', approved_notifies_applicant)


def back_to_pending_renotifies():
    start = last_id()
    admin_sql("UPDATE \"OvertimeApprovals\" SET status = 'pending', approved_by = NULL, approved_at = NULL WHERE id = 202")
    expect(outbox(start), ['overtime_pending>worker:1'], 'renotify')


check('承認済みから承認待ちに戻ったら、もう一度承認者に送る（Q3）', back_to_pending_renotifies)


def real_rpc_path():
    # 本物の approve_overtime（職長 田中の個人アカウント）で承認しても通知が積まれる
    start = last_id()
    admin_sql('UPDATE "OvertimeApprovals" SET updated_at = now() WHERE id = 206')
    hours, updated = admin_sql('SELECT requested_hours, updated_at FROM "OvertimeApprovals" WHERE id = 206').split('|')
    run(f"SELECT approve_overtime(206, '田中 太郎', 1, {hours}, '{updated}')", TANAKA)
    expect(outbox(start), ['overtime_approved>worker:6'], 'rpc')


check('approve_overtime で承認しても通知が積まれる（作業員のログインから）', real_rpc_path)


def allowance():
    start = last_id()
    admin_sql("INSERT INTO \"WorkAllowanceApprovals\" (id, project_id, worker_name, date, status, task_names) VALUES "
              "(301, 1, '未発行 五郎', '2026-12-01', 'pending', ARRAY['ケレン','下塗り'])")   # 作業手当は管理者でも職長へ
    admin_sql("UPDATE \"WorkAllowanceApprovals\" SET status = 'approved', approved_by = '田中 太郎', "
              "approved_task_names = ARRAY['ケレン'] WHERE id = 301")
    expect(outbox(start), ['allowance_pending>worker:1', 'allowance_approved>worker:5'], 'allowance')
    msgs = admin_sql(f'SELECT string_agg(message, \'|\' ORDER BY id) FROM notification_outbox WHERE id > {start}')
    assert '作業手当（ケレン・下塗り）' in msgs and '作業手当（ケレン）' in msgs, msgs


check('作業手当: 承認待ちは職長へ、承認済みは本人へ', allowance)


def settings_off():
    start = last_id()
    admin_sql('UPDATE system_settings SET lineworks_notify_approval_pending = false')
    admin_sql("INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours) VALUES (208, 1, '事務兼 六子', '2026-12-04', 'pending', 1)")
    admin_sql('UPDATE system_settings SET lineworks_notify_approval_pending = true, lineworks_enabled = false')
    admin_sql("INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours) VALUES (209, 1, '事務兼 六子', '2026-12-05', 'pending', 1)")
    admin_sql('UPDATE system_settings SET lineworks_enabled = true')
    expect(outbox(start), [], 'off')


check('種類ごとの OFF・全体の OFF では積まない（Q8）', settings_off)


def estimates():
    start = last_id()
    admin_sql("INSERT INTO estimates (id, estimate_number, title, customer_id, staff_id, approver_staff_id, status) VALUES "
              "(1, 'E-001', '外壁塗装工事', 1, 4, 2, 'draft'), (2, 'E-002', '屋根', 1, 2, 2, 'draft')")
    admin_sql("UPDATE estimates SET status = 'pending' WHERE id IN (1, 2)")   # 2 は依頼者＝承認者 → 送らない
    admin_sql("UPDATE estimates SET status = 'returned', returned_reason = '単価を見直してください' WHERE id = 1")
    admin_sql("UPDATE estimates SET status = 'draft' WHERE id = 1")
    admin_sql("UPDATE estimates SET status = 'pending' WHERE id = 1")
    admin_sql("UPDATE estimates SET status = 'approved' WHERE id = 1")
    expect(outbox(start), ['estimate_pending>staff:2', 'estimate_returned>staff:4',
                           'estimate_pending>staff:2', 'estimate_approved>staff:4'], 'estimates')
    msg = admin_sql("SELECT message FROM notification_outbox WHERE kind = 'estimate_returned'")
    for part in ['【見積が差し戻されました】', '見積 No.E-001', '山田建設 様', '外壁塗装工事', '承認者: 管理者A', '理由: 単価を見直してください']:
        assert part in msg, (part, msg)


check('見積: 承認依頼は承認者へ、承認・差し戻しは依頼者へ', estimates)


def trigger_errors_do_not_block():
    # 通知の作成で失敗しても、元の保存は通る
    admin_sql('ALTER TABLE public.notification_outbox ADD CONSTRAINT tmp_block CHECK (false) NOT VALID')
    admin_sql("INSERT INTO \"OvertimeApprovals\" (id, project_id, worker_name, date, status, requested_hours) VALUES (210, 1, '事務兼 六子', '2026-12-06', 'pending', 1)")
    admin_sql('ALTER TABLE public.notification_outbox DROP CONSTRAINT tmp_block')
    expect(admin_sql('SELECT status FROM "OvertimeApprovals" WHERE id = 210'), 'pending', 'saved')


check('通知の作成に失敗しても、元の保存は止めない', trigger_errors_do_not_block)


def claim_and_retry():
    admin_sql("UPDATE notification_outbox SET status = 'sent'")
    admin_sql("INSERT INTO notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message, status, attempts, last_attempt_at) VALUES "
              "('overtime_pending', 'x', 1, 'worker', 1, 'a', 'pending', 0, NULL), "
              "('overtime_pending', 'x', 2, 'worker', 1, 'b', 'failed', 1, now() - interval '5 minutes'), "
              "('overtime_pending', 'x', 3, 'worker', 1, 'c', 'failed', 1, now()), "                          # まだ早い
              "('overtime_pending', 'x', 4, 'worker', 1, 'd', 'failed', 3, now() - interval '1 hour'), "     # 3 回で終わり
              "('overtime_pending', 'x', 5, 'worker', 1, 'e', 'sending', 1, now() - interval '11 minutes'), "  # 止まった送信
              "('overtime_pending', 'x', 6, 'worker', 1, 'f', 'sending', 3, now() - interval '11 minutes')")
    got = service("SELECT string_agg(source_id::text || ':' || attempts, ',' ORDER BY source_id) FROM claim_notification_outbox(200)")
    expect(got, '1:1,2:2,5:2', 'claimed')
    expect(service('SELECT count(*) FROM claim_notification_outbox(200)'), '0', 'locked by status')
    admin_sql('SELECT _lineworks_dispatch_tick()')
    expect(admin_sql("SELECT status FROM notification_outbox WHERE source_table = 'x' AND source_id = 6"), 'failed', 'stuck → failed')
    run('SELECT claim_notification_outbox(1)', ADMIN_A, fail='permission denied')


check('送る行の取り出し: 未送信・送り直し・止まった送信だけ。3 回で終わる（Q10）', claim_and_retry)


def rls():
    expect(run('SELECT count(*) > 0 FROM notification_outbox', OFFICE), 't', 'office reads')
    expect(run('SELECT count(*) FROM notification_outbox', TANAKA), '0', 'worker reads nothing')
    run("INSERT INTO notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message) "
        "VALUES ('overtime_pending', 'x', 9, 'worker', 1, 'x')", ADMIN_A, fail='permission denied')
    run('SELECT _kick_lineworks_dispatch()', ADMIN_A, fail='permission denied')
    run('SELECT token FROM lineworks_dispatch_token', ADMIN_A, fail='permission denied')
    run('SELECT token FROM lineworks_dispatch_token', role='anon', fail='permission denied')


check('送信待ちの表は事務・管理者だけが読める。画面から書けない。合言葉はだれも読めない', rls)


def approved_early_from_row():
    # 承認済みの通知は、そのとき入っている早出の内訳を使う（日報の保存で入った後なので新しい）
    start = last_id()
    admin_sql("UPDATE \"OvertimeApprovals\" SET requested_early_hours = 1 WHERE id = 201")
    admin_sql("UPDATE \"OvertimeApprovals\" SET status = 'approved', approved_by = '鈴木 次郎' WHERE id = 201")
    msg = admin_sql(f'SELECT message FROM notification_outbox WHERE id > {start}')
    assert '時間外 2.0 時間（うち早出 1.0 時間）' in msg and '承認: 鈴木 次郎' in msg, msg


check('承認済みの通知にも早出の内訳が出る', approved_early_from_row)


def token_kept_on_rerun():
    before = admin_sql('SELECT token FROM lineworks_dispatch_token')
    apply_mig()
    expect(admin_sql('SELECT token FROM lineworks_dispatch_token'), before, 'token kept')


check('マイグレーションを流し直しても合言葉は変わらない', token_kept_on_rerun)

print(f'{len(passed)} LINE WORKS notification DB regressions passed; isolated database: {database}')
