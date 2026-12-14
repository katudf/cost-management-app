"""Run paid leave phase 2 (requests and approvals, docs/specs/paid-leave.md) SQL regressions on a separate localhost PostgreSQL cluster.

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
database = 'paid_leave_req_test_' + uuid.uuid4().hex[:12]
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

    def rerun():
        apply(MIG)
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
        return admin_sql(f"SELECT id || ':' || status || ':' || coalesce(current_step::text, '-') || ':' || source"
                         f" FROM paid_leave_requests WHERE {where} ORDER BY id DESC LIMIT 1")

    state = {}

    def advance_checks():
        rid = run("SELECT request_paid_leave(_today_jst() + 10, 'full', '旅行')", TANAKA)
        state['advance'] = rid
        expect(req_of(f'id = {rid}'), f'{rid}:pending:1:advance', 'pending step 1')
        expect(admin_sql(f"SELECT string_agg(step || '=' || approver_worker_id, ',' ORDER BY step) FROM paid_leave_request_steps WHERE request_id = {rid}"),
               '1=2,2=5', 'chain saved')
        # 本人・事務・2 段目の人は 1 段目を決められない
        run(f"SELECT decide_paid_leave({rid}, 'approved')", TANAKA, fail='この段の承認者だけ')
        run(f"SELECT decide_paid_leave({rid}, 'approved')", OFFICE, fail='この段の承認者だけ')
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO, fail='この段の承認者だけ')
        # 承認待ちの一覧: 鈴木に出る
        expect(run("SELECT string_agg(request_id || ':' || proxy, ',') FROM get_paid_leave_approval_queue()", SUZUKI), f'{rid}:false', 'queue')
        expect(run(f"SELECT decide_paid_leave({rid}, 'approved', 'OK')", SUZUKI), 'pending', 'step 1 done')
        expect(run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO), 'approved', 'step 2 done')
        expect(admin_sql(f"SELECT count(*) FROM \"Assignments\" WHERE \"workerId\" = 1 AND date = _today_jst() + 10 AND title = '有給'"), '1', 'assignment')
        # 古い付与分（3 日）から 1 日
        expect(admin_sql(f"SELECT string_agg(g.days || '/' || u.days, ',') FROM paid_leave_usages u JOIN paid_leave_grants g ON g.id = u.grant_id WHERE u.request_id = {rid}"),
               '3.0/1.0', 'fifo')
        expect(run("SELECT string_agg(remaining_days::text, ',' ORDER BY grant_date) FROM get_paid_leave_balances()", TANAKA), '2.0,10.0', 'balance')
        # 同じ日の重なる申請・過去の日は止める
        run("SELECT request_paid_leave(_today_jst() + 10, 'am')", TANAKA, fail='もう有給の申請')
        run("SELECT request_paid_leave(_today_jst() - 1, 'am')", TANAKA, fail='今日以後')
    check('事前の申請と 2 段の承認（配置表に入り、古い付与分から引く）', advance_checks)

    def balance_checks():
        # 鈴木は 1 日。終日を申請すると、承認待ちを引いた残りが 0 になり、次は止まる
        run("SELECT request_paid_leave(_today_jst() + 5, 'full')", SUZUKI)
        expect(run("SELECT get_paid_leave_available(_today_jst() + 6)", SUZUKI), '0.0', 'available minus pending')
        run("SELECT request_paid_leave(_today_jst() + 6, 'am')", SUZUKI, fail='残りが足りません')
        # 鈴木の申請は鈴木を飛ばして五郎が 1 段目
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 2 ORDER BY id DESC LIMIT 1")
        expect(admin_sql(f"SELECT string_agg(step || '=' || approver_worker_id, ',') FROM paid_leave_request_steps WHERE request_id = {rid}"), '1=5', 'skip self')
        # 退職日以後は申請できない
        admin_sql("UPDATE \"Workers\" SET resignation_date = _today_jst() + 20 WHERE id = 1")
        run("SELECT request_paid_leave(_today_jst() + 20, 'am')", TANAKA, fail='退職日')
        admin_sql("UPDATE \"Workers\" SET resignation_date = NULL WHERE id = 1")
        # 取り下げは本人だけ
        run(f"SELECT withdraw_paid_leave({rid})", TANAKA, fail='自分の申請だけ')
        run(f"SELECT withdraw_paid_leave({rid})", SUZUKI)
        expect(req_of(f'id = {rid}'), f'{rid}:withdrawn:-:advance', 'withdrawn')
        expect(run("SELECT get_paid_leave_available(_today_jst() + 6)", SUZUKI), '1.0', 'available back')
    check('使える残りの判定（承認待ちを引く・退職日・取り下げ）', balance_checks)

    def daily_report_checks():
        save = "SELECT jsonb_array_length(save_worker_day_leave(1, '田中 太郎', _today_jst() - 2, '{}'::jsonb))"
        run(save.format('[{"title": "有給(午前)"}]'), TANAKA)
        expect(req_of("worker_id = 1 AND leave_date = _today_jst() - 2"), req_of("worker_id = 1 AND leave_date = _today_jst() - 2").split(':')[0] + ':pending:1:daily_report', 'daily report request')
        # 同じ内容で再保存しても申請は増えない
        run(save.format('[{"title": "有給(午前)"}]'), TANAKA)
        expect(admin_sql("SELECT count(*) FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() - 2"), '1', 'no duplicate')
        # 外すと取り下げ
        run(save.format('[]'), TANAKA)
        expect(admin_sql("SELECT status FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() - 2"), 'withdrawn', 'removed')
        # 入れ直すと同じ申請が承認待ちに戻る（新しい申請は作らない）
        run(save.format('[{"title": "有給(午前)"}]'), TANAKA)
        expect(admin_sql("SELECT count(*) || ':' || min(status) FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst() - 2"),
               '1:pending', 'restored pending')
        # 鈴木（残り 1 日）が 2 日入れると 2 日目は足りないが止めない
        run("SELECT save_worker_day_leave(2, '鈴木 次郎', _today_jst() - 3, '[{\"title\": \"有給\"}]'::jsonb)", SUZUKI)
        run("SELECT save_worker_day_leave(2, '鈴木 次郎', _today_jst() - 4, '[{\"title\": \"有給\"}]'::jsonb)", SUZUKI)
        expect(admin_sql("SELECT string_agg(insufficient_balance::text, ',' ORDER BY leave_date DESC) FROM paid_leave_requests"
                         " WHERE worker_id = 2 AND leave_date IN (_today_jst() - 3, _today_jst() - 4)"), 'false,true', 'insufficient flagged')
        # 却下すると配置表の行も消える（五郎が 1 段目）
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 2 AND leave_date = _today_jst() - 4")
        expect(run(f"SELECT decide_paid_leave({rid}, 'rejected', '人手不足')", GORO), 'rejected', 'rejected')
        expect(admin_sql("SELECT count(*) FROM \"Assignments\" WHERE \"workerId\" = 2 AND date = _today_jst() - 4"), '0', 'row removed')
    check('日報からの有給（承認待ち・再保存で増えない・外すと取り下げ・却下で配置表から消える）', daily_report_checks)

    def admin_chart_checks():
        # 事務が配置表で事務兼（所属なし）に有給を入れる → 承認者なしの承認待ち、事務が代わりに承認
        run("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (6, NULL, _today_jst() + 3, '有給')", OFFICE)
        rid = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 6")
        expect(req_of(f'id = {rid}'), f'{rid}:pending:1:admin', 'admin source')
        expect(admin_sql(f"SELECT requested_by::text FROM paid_leave_requests WHERE id = {rid}"), uid(OFFICE), 'requested_by')
        expect(admin_sql(f"SELECT approver_worker_id IS NULL FROM paid_leave_request_steps WHERE request_id = {rid}"), 't', 'no approver')
        expect(run("SELECT string_agg(request_id || ':' || proxy, ',') FROM get_paid_leave_approval_queue()", OFFICE), f'{rid}:true', 'office queue')
        run(f"SELECT decide_paid_leave({rid}, 'approved')", TANAKA, fail='事務・管理者が決めます')
        expect(run(f"SELECT decide_paid_leave({rid}, 'approved')", OFFICE), 'approved', 'proxy approve')
        expect(admin_sql(f"SELECT assignment_id = (SELECT id FROM \"Assignments\" WHERE \"workerId\" = 6) FROM paid_leave_requests WHERE id = {rid}"), 't', 'same row')
        # 配置表から消すと取り消し（使った分も戻る）
        run("DELETE FROM \"Assignments\" WHERE \"workerId\" = 6", OFFICE)
        expect(req_of(f'id = {rid}'), f'{rid}:cancelled:-:admin', 'cancelled by delete')
        expect(admin_sql(f"SELECT count(*) FROM paid_leave_usages WHERE request_id = {rid}"), '0', 'usage removed')
        # 配置表の「元に戻す」（同じ行を新しい ID で入れ直す）→ 承認済みに戻り、消化も戻る
        run("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (6, NULL, _today_jst() + 3, '有給')", OFFICE)
        expect(req_of(f'id = {rid}'), f'{rid}:approved:-:admin', 'restored approved')
        expect(admin_sql("SELECT count(*) FROM paid_leave_requests WHERE worker_id = 6"), '1', 'no new request')
        expect(admin_sql(f"SELECT sum(days) FROM paid_leave_usages WHERE request_id = {rid}"), '1.0', 'usage back')
        expect(admin_sql(f"SELECT assignment_id = (SELECT id FROM \"Assignments\" WHERE \"workerId\" = 6) FROM paid_leave_requests WHERE id = {rid}"), 't', 'relinked')
    check('事務が配置表から入れた有給（P3・承認者なしは代理で承認・消すと取り消し）', admin_chart_checks)

    def cancel_checks():
        rid = state['advance']
        # 本人は取得日より前なら取り消せる
        run(f"SELECT cancel_paid_leave({rid}, '予定変更')", TANAKA)
        expect(req_of(f'id = {rid}'), f'{rid}:cancelled:-:advance', 'self cancel')
        expect(admin_sql("SELECT count(*) FROM \"Assignments\" WHERE \"workerId\" = 1 AND date = _today_jst() + 10"), '0', 'row gone')
        expect(run("SELECT string_agg(remaining_days::text, ',' ORDER BY grant_date) FROM get_paid_leave_balances()", TANAKA), '3.0,10.0', 'restored')
        # 今日の有給（事務が入れて 2 段承認）は本人は取り消せない・日報から消すのも止まる。事務はできる
        run("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (1, NULL, _today_jst(), '有給')", OFFICE)
        rid2 = admin_sql("SELECT id FROM paid_leave_requests WHERE worker_id = 1 AND leave_date = _today_jst()")
        run(f"SELECT decide_paid_leave({rid2}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid2}, 'approved')", GORO)
        run(f"SELECT cancel_paid_leave({rid2})", TANAKA, fail='事務・管理者に頼んで')
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst(), '[]'::jsonb)", TANAKA, fail='取得日以後は取り消せません')
        run(f"SELECT cancel_paid_leave({rid2}, '誤り')", OFFICE)
        expect(req_of(f'id = {rid2}'), f'{rid2}:cancelled:-:admin', 'office cancel')
    check('承認後の取り消し（本人は取得日より前だけ、事務はいつでも）', cancel_checks)

    def obligation_checks():
        # 10 日の付与の期間に承認済みの有給を数える（田中: 今日の分は取り消したので、新しく 1 日承認する）
        rid = run("SELECT request_paid_leave(_today_jst() + 30, 'pm')", TANAKA)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO)
        expect(run("SELECT taken_days FROM get_paid_leave_obligations() WHERE worker_id = 1", OFFICE), '0.5', 'taken counted')
    check('年 5 日に承認済みの有給を数える', obligation_checks)

    def overlap_checks():
        # 事前に午後を申請（承認待ち・行なし）→ 日報で同じ日に終日 → 事前の申請は取り下げ、終日の申請だけが残る
        rid = run("SELECT request_paid_leave(_today_jst() + 40, 'pm')", TANAKA)
        run("SELECT save_worker_day_leave(1, '田中 太郎', _today_jst() + 40, '[{\"title\": \"有給\"}]'::jsonb)", TANAKA)
        expect(req_of(f'id = {rid}'), f'{rid}:withdrawn:-:advance', 'advance replaced')
        expect(admin_sql("SELECT string_agg(part || ':' || status, ',') FROM paid_leave_requests"
                         " WHERE worker_id = 1 AND leave_date = _today_jst() + 40 AND status = 'pending'"), 'full:pending', 'full only')
        # 承認済みの午後（today+30。行あり）に終日の行を重ねると止める
        run("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (1, NULL, _today_jst() + 30, '有給')",
            OFFICE, fail='もう午後の有給（承認済み）')
    check('終日と半日の申請を重ねない（承認待ちの事前の申請は置き換え、承認済みには重ねられない）', overlap_checks)

    def legacy_checks():
        # 申請を始めた日より前の行は申請にしない（システムより前の記録の入れ直し・移動）
        run("INSERT INTO \"Assignments\" (\"workerId\", \"projectId\", date, title) VALUES (2, NULL, _today_jst() - 45, '有給')", OFFICE)
        expect(admin_sql("SELECT count(*) FROM paid_leave_requests WHERE worker_id = 2 AND leave_date = _today_jst() - 45"), '0', 'legacy skipped')
        run("DELETE FROM \"Assignments\" WHERE \"workerId\" = 2 AND date = _today_jst() - 45", OFFICE)
    check('申請を始めた日より前の有給の行は申請にしない', legacy_checks)

    def delete_checks():
        # 期限の早い手での付与（1 日）を足し、承認した有給がそこから引かれる → 付与を消すと次に古い付与分から引き直す
        run("SELECT save_paid_leave_grant(1, _today_jst() - 50, 1, 'manual', 'confirmed', NULL, '誤り', _today_jst() + 200)", OFFICE)
        gid = admin_sql("SELECT id FROM paid_leave_grants WHERE worker_id = 1 AND grant_date = _today_jst() - 50")
        rid = run("SELECT request_paid_leave(_today_jst() + 50, 'am')", TANAKA)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", SUZUKI)
        run(f"SELECT decide_paid_leave({rid}, 'approved')", GORO)
        expect(admin_sql(f"SELECT string_agg(grant_id::text, ',') FROM paid_leave_usages WHERE request_id = {rid}"), gid, 'used manual grant')
        run(f"SELECT add_paid_leave_adjustment({gid}, 1, '足し')", OFFICE)
        run(f"SELECT delete_paid_leave_grant({gid})", TANAKA, fail='事務・管理者だけ')
        run(f"SELECT delete_paid_leave_grant({gid})", OFFICE)
        expect(admin_sql(f"SELECT count(*) FROM paid_leave_grants WHERE id = {gid}"), '0', 'grant gone')
        expect(admin_sql(f"SELECT g.days::text || '/' || u.days FROM paid_leave_usages u JOIN paid_leave_grants g ON g.id = u.grant_id WHERE u.request_id = {rid}"),
               '3.0/0.5', 'reallocated to old grant')
        # 移行の付与は消せない
        run("SELECT save_paid_leave_grant(5, _today_jst() - 100, 4, 'migration', 'confirmed', NULL, '移行', _today_jst() + 600)", OFFICE)
        mig = admin_sql("SELECT id FROM paid_leave_grants WHERE worker_id = 5 AND source = 'migration'")
        run(f"SELECT delete_paid_leave_grant({mig})", OFFICE, fail='手で追加した付与だけ')
        # 手での修正: 消すと付与日数がマイナスになる修正は消せない
        new_gid = admin_sql("SELECT id FROM paid_leave_grants WHERE worker_id = 1 AND days = 10")
        run(f"SELECT add_paid_leave_adjustment({new_gid}, 2, '足す')", OFFICE)
        run(f"SELECT add_paid_leave_adjustment({new_gid}, -12, '全部引く')", OFFICE)
        plus = admin_sql(f"SELECT id FROM paid_leave_adjustments WHERE grant_id = {new_gid} AND delta_days = 2")
        minus = admin_sql(f"SELECT id FROM paid_leave_adjustments WHERE grant_id = {new_gid} AND delta_days = -12")
        run(f"SELECT delete_paid_leave_adjustment({plus})", OFFICE, fail='マイナスになります')
        run(f"SELECT delete_paid_leave_adjustment({minus})", TANAKA, fail='事務・管理者だけ')
        run(f"SELECT delete_paid_leave_adjustment({minus})", OFFICE)
        run(f"SELECT delete_paid_leave_adjustment({plus})", OFFICE)
        expect(admin_sql(f"SELECT count(*) FROM paid_leave_adjustments WHERE grant_id = {new_gid}"), '0', 'adjustments gone')
        run("SELECT delete_paid_leave_grant(1)", role='anon', fail='permission denied')
    check('手で追加した付与・手での修正を消す（消化は古い付与分から引き直す）', delete_checks)

    def rls_checks():
        # 本人・承認者・事務は見える。関係ない人は見えない
        expect(run("SELECT count(*) > 0 FROM paid_leave_requests WHERE worker_id = 1", SUZUKI), 't', 'approver sees')
        expect(run("SELECT count(*) FROM paid_leave_requests WHERE worker_id = 2", TANAKA), '0', 'other worker hidden')
        expect(run("SELECT count(*) > 0 FROM paid_leave_request_steps", TANAKA), 't', 'own steps')
        run("INSERT INTO paid_leave_requests (worker_id, leave_date, part, days, source, status, current_step)"
            " VALUES (1, _today_jst(), 'full', 1, 'advance', 'pending', 1)", OFFICE, fail='permission denied')
        run("UPDATE paid_leave_requests SET status = 'approved'", OFFICE, fail='permission denied')
        run("SELECT * FROM get_paid_leave_approval_queue()", role='anon', fail='permission denied')
        run("SELECT get_paid_leave_available(_today_jst(), 2)", TANAKA, fail='他の社員の有給')
    check('RLS（本人・承認者・事務だけが見え、直接は書けない）', rls_checks)

    print(f'{len(passed)} checks passed')
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')
