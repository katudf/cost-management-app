"""Run the admin task record RPC (supabase/migrations/20261210000000_admin_task_record_rpcs.sql) SQL regressions
on a separate localhost PostgreSQL cluster.

Example: python scripts/test-admin-task-record-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
"""
import argparse
import json
import re
import subprocess
import uuid
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
args = parser.parse_args()
if args.port == 5432:
    parser.error('Use a separate test cluster port, not 5432.')
root = Path(__file__).resolve().parents[1]
database = 'admin_task_record_test_' + uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', str(args.port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']


def raw(sql, db=database):
    return subprocess.run(base + ['-d', db], input=sql, text=True, encoding='utf-8', capture_output=True)


def admin_sql(sql):
    result = raw(sql)
    assert result.returncode == 0, (sql, result.stderr)
    return result.stdout.strip()


def run(sql, staff_role='office', role='authenticated', fail=None):
    """ログイン中の担当者（staff_role）として、authenticated（か anon）で実行する。"""
    result = raw(f"SET ROLE {role}; SET test.staff_role = '{staff_role}';\n" + sql)
    if fail:
        assert result.returncode and fail in result.stderr, (sql, result.stdout, result.stderr)
    else:
        assert result.returncode == 0, (sql, result.stderr)
    return result.stdout.strip()


def expect(actual, wanted, label):
    assert actual == wanted, (label, actual, wanted)


passed = []


def check(name, action):
    action()
    passed.append(name)
    print('PASS', name, flush=True)


assert raw(f'CREATE DATABASE {database}', db='postgres').returncode == 0
for file in ['tests/db/admin-task-record-fixture.sql',
             'supabase/migrations/20261105030000_overtime_early_split_and_approval_notice.sql',
             'supabase/migrations/20261105040000_compute_early_overtime_in_db.sql',
             'tests/db/admin-task-record-fixture-early.sql']:
    result = raw((root / file).read_text(encoding='utf-8'))
    assert result.returncode == 0, (file, result.stderr)

# 20261130000000（早出の条件）の承認申請まわりの関数だけを、マイグレーションの本文そのままで入れる
# （全体は save_daily_report など本番の多くの表に依存するため流さない）
early = (root / 'supabase/migrations/20261130000000_early_overtime_conditions.sql').read_text(encoding='utf-8')
for name in ['_late_overtime_total', '_unapproved_early_total', '_sync_overtime_approval_from_records']:
    match = re.search(r'CREATE OR REPLACE FUNCTION public\.' + name + r'\(.*?\n\$function\$;', early, re.S)
    assert match, name
    result = raw(match.group(0))
    assert result.returncode == 0, (name, result.stderr)

for file in ['supabase/migrations/20261210000000_admin_task_record_rpcs.sql',
             # 再実行できる
             'supabase/migrations/20261210000000_admin_task_record_rpcs.sql']:
    result = raw((root / file).read_text(encoding='utf-8'))
    assert result.returncode == 0, (file, result.stderr)


def record(worker, date, task=1, overtime=0, start=None, end=None, allowance=False, hours=8):
    s = f"'{start}'" if start else 'NULL'
    e = f"'{end}'" if end else 'NULL'
    return admin_sql(
        'INSERT INTO "TaskRecords" (project_id, project_task_id, date, worker_name, hours, overtime_hours, '
        f"start_time, end_time, work_allowance) VALUES (1, {task}, '{date}', '{worker}', {hours}, {overtime}, {s}, {e}, "
        f"{'true' if allowance else 'false'}) RETURNING id")


def ot(worker, date):
    """残業申請の status:requested:approved:reason（無ければ空文字）"""
    return admin_sql(
        "SELECT status||':'||requested_hours::numeric(5,2)||':'||coalesce(approved_hours::numeric(5,2)::text, '-')"
        "||':'||coalesce(reason, '-') "
        f"FROM \"OvertimeApprovals\" WHERE project_id = 1 AND worker_name = '{worker}' AND date = '{date}'")


def wa(worker, date):
    """作業手当申請の status:作業項目（無ければ空文字）"""
    return admin_sql(
        "SELECT status||':'||array_to_string(ARRAY(SELECT unnest(task_names) ORDER BY 1), ',') "
        f"FROM \"WorkAllowanceApprovals\" WHERE project_id = 1 AND worker_name = '{worker}' AND date = '{date}'")


def sync_like_worker_screen(worker, date, reason=None):
    """作業員画面からの保存と同じ同期（save_daily_report の中身）で、元の申請を立てる"""
    r = f"'{reason}'" if reason else 'NULL'
    admin_sql(f"SELECT _sync_task_record_approvals(1, '{worker}', '{date}', true, true, {r})")


def update(record_id, changes, **kw):
    return run(f"SELECT admin_update_task_record({record_id}, $j${json.dumps(changes, ensure_ascii=False)}$j$::jsonb)", **kw)


A, B = '作業員A', '作業員B'

# ---------- 権限 ----------
check('anon cannot execute', lambda: (
    run("SELECT admin_update_task_record(1, '{}'::jsonb)", role='anon', fail='permission denied'),
    run('SELECT admin_delete_task_record(1)', role='anon', fail='permission denied'))[-1])
check('worker and viewer logins are refused', lambda: (
    run("SELECT admin_update_task_record(1, '{}'::jsonb)", staff_role='worker', fail='権限がありません'),
    run('SELECT admin_delete_task_record(1)', staff_role='viewer', fail='権限がありません'))[-1])
check('internal sync helper is not callable', lambda: run(
    "SELECT _sync_task_record_approvals(1, 'x', '2026-12-01', true, true, NULL)", fail='permission denied'))
check('admin can execute', lambda: run('SELECT admin_delete_task_record(-1)', staff_role='admin'))

# ---------- 作業員の付け替え ----------
D1 = '2026-12-01'
R1 = record(A, D1, overtime=2)
sync_like_worker_screen(A, D1, reason='塗り残し')
check('worker change moves the pending overtime request (A removed, B pending, reason kept)', lambda: (
    expect(ot(A, D1), 'pending:2.00:-:塗り残し', 'before'),
    update(R1, {'worker_name': B}),
    expect(ot(A, D1), '', 'A removed'),
    expect(ot(B, D1), 'pending:2.00:-:塗り残し', 'B pending'))[-1])

# ---------- 承認済みの扱い ----------
D2 = '2026-12-02'
R2a = record(A, D2, overtime=1, task=1)
R2b = record(A, D2, overtime=1, task=2)
sync_like_worker_screen(A, D2)
admin_sql(f"UPDATE \"OvertimeApprovals\" SET status = 'approved', approved_hours = 2, approved_by = '職長' "
          f"WHERE worker_name = '{A}' AND date = '{D2}'")
check('moving one of two rows sends the approved request back to pending; the other side gets a new pending', lambda: (
    update(R2b, {'worker_name': B}),
    expect(ot(A, D2), 'pending:1.00:-:-', 'A back to pending'),
    expect(ot(B, D2), 'pending:1.00:-:-', 'B new pending'))[-1])
check('moving it back keeps B removed and A pending', lambda: (
    update(R2b, {'worker_name': A}),
    expect(ot(B, D2), '', 'B removed'),
    expect(ot(A, D2), 'pending:2.00:-:-', 'A pending 2'))[-1])

# ---------- 日付の変更 ----------
D3, D3b = '2026-12-03', '2026-12-04'
R3 = record(A, D3, overtime=1.5)
sync_like_worker_screen(A, D3)
check('date change moves the request', lambda: (
    update(R3, {'date': D3b}),
    expect(ot(A, D3), '', 'old date removed'),
    expect(ot(A, D3b), 'pending:1.50:-:-', 'new date pending'))[-1])

# ---------- 早出は承認の対象外 ----------
D4 = '2026-12-05'
R4 = record(A, D4, overtime=3, start='06:00', end='18:00')
sync_like_worker_screen(A, D4)
check('early overtime is excluded from the moved request', lambda: (
    expect(ot(A, D4), 'pending:1.00:-:-', 'late only'),
    update(R4, {'worker_name': B}),
    expect(ot(A, D4), '', 'A removed'),
    expect(ot(B, D4), 'pending:1.00:-:-', 'B late only'))[-1])

# ---------- 削除 ----------
D5 = '2026-12-06'
R5a = record(A, D5, overtime=1, task=1)
R5b = record(A, D5, overtime=0.5, task=2)
sync_like_worker_screen(A, D5)
check('delete recomputes, and removes the request when no overtime is left', lambda: (
    run(f'SELECT admin_delete_task_record({R5a})'),
    expect(ot(A, D5), 'pending:0.50:-:-', 'recomputed'),
    run(f'SELECT admin_delete_task_record({R5b})'),
    expect(ot(A, D5), '', 'removed'),
    expect(admin_sql(f'SELECT count(*) FROM "TaskRecords" WHERE id IN ({R5a}, {R5b})'), '0', 'rows deleted'))[-1])
check('deleting a row that is already gone does nothing', lambda: run(f'SELECT admin_delete_task_record({R5a})'))

# ---------- 作業手当 ----------
D6 = '2026-12-07'
R6 = record(A, D6, allowance=True, task=1)
sync_like_worker_screen(A, D6)
check('task change renames the allowance request', lambda: (
    expect(wa(A, D6), 'pending:塗装', 'before'),
    update(R6, {'project_task_id': 2}),
    expect(wa(A, D6), 'pending:足場', 'renamed'))[-1])
check('worker change moves the allowance request', lambda: (
    update(R6, {'worker_name': B}),
    expect(wa(A, D6), '', 'A removed'),
    expect(wa(B, D6), 'pending:足場', 'B pending'))[-1])
check('deleting removes the allowance request', lambda: (
    run(f'SELECT admin_delete_task_record({R6})'),
    expect(wa(B, D6), '', 'removed'))[-1])

# ---------- 承認申請に関係の無い変更は申請を触らない ----------
D7 = '2026-12-08'
R7 = record(A, D7, overtime=1)
R7plain = record(A, D7, task=2)
sync_like_worker_screen(A, D7)
admin_sql("UPDATE \"OvertimeApprovals\" SET updated_at = '2000-01-01' WHERE date = '" + D7 + "'")


def untouched():
    expect(admin_sql(f"SELECT updated_at::date FROM \"OvertimeApprovals\" WHERE date = '{D7}'"), '2000-01-01', 'untouched')


check('hours and note changes do not touch the request', lambda: (
    update(R7, {'hours': 6, 'note': 'メモ'}),
    expect(admin_sql(f'SELECT hours||\':\'||note FROM "TaskRecords" WHERE id = {R7}'), '6:メモ', 'saved'),
    untouched())[-1])
check('moving a row without overtime or allowance does not touch the request', lambda: (
    update(R7plain, {'worker_name': B}),
    untouched(),
    expect(ot(B, D7), '', 'no request for B'))[-1])

# ---------- 出発時間の承認が要る早出 ----------
D10 = '2026-12-11'
admin_sql('INSERT INTO "WorkerDailyDepartures" (worker_name, date, project_id, departure_time, early_unapproved_hours) '
          f"VALUES ('{B}', '{D10}', 1, '05:30', 1)")
R10 = record(A, D10, task=1)
check('moving a row without overtime still syncs the side whose departure needs approval', lambda: (
    expect(ot(B, D10), '', 'no request yet'),
    update(R10, {'worker_name': B}),
    expect(ot(B, D10), 'pending:1.00:-:-', 'B pending for the departure'),
    expect(admin_sql(f"SELECT requested_early_hours FROM \"OvertimeApprovals\" WHERE worker_name = '{B}' AND date = '{D10}'"),
           '1.00', 'early part'))[-1])
admin_sql(f"UPDATE \"OvertimeApprovals\" SET updated_at = '2000-01-01', requested_early_hours = 0 "
          f"WHERE worker_name = '{B}' AND date = '{D10}'")
check('same total fixes the early part without bumping the version', lambda: (
    run(f'SELECT admin_delete_task_record({record(B, D10, task=2)})'),
    expect(admin_sql(f"SELECT requested_early_hours||':'||updated_at::date FROM \"OvertimeApprovals\" "
                     f"WHERE worker_name = '{B}' AND date = '{D10}'"), '1.00:2000-01-01', 'early fixed, version kept'))[-1])

# ---------- 入力途中の空の作業員名 ----------
D8 = '2026-12-09'
R8 = record(A, D8, overtime=1)
sync_like_worker_screen(A, D8)
check('blank worker name gets no request', lambda: (
    update(R8, {'worker_name': ''}),
    expect(ot(A, D8), '', 'A removed'),
    expect(admin_sql("SELECT count(*) FROM \"OvertimeApprovals\" WHERE worker_name = ''"), '0', 'none for blank'),
    update(R8, {'worker_name': B}),
    expect(ot(B, D8), 'pending:1.00:-:-', 'B pending'))[-1])

# ---------- 入力の確認 ----------
check('unknown keys are refused', lambda: run(
    f"SELECT admin_update_task_record({R8}, '{{\"overtime_hours\": 9}}'::jsonb)", fail='保存内容が不正'))
check('task from another project is refused', lambda: update(R8, {'project_task_id': 3}, fail='この現場の作業項目ではありません'))
check('missing row is reported', lambda: update(999999, {'hours': 1}, fail='既に削除されています'))


def slot_conflict():
    D9 = '2026-12-10'
    record(B, D9, start='08:00', end='17:00')
    other = record(A, D9, start='08:00', end='17:00', overtime=1)
    sync_like_worker_screen(A, D9)
    update(other, {'worker_name': B}, fail='既にあります')
    # 何も変わっていない（日報も申請も）
    expect(admin_sql(f'SELECT worker_name FROM "TaskRecords" WHERE id = {other}'), A, 'row unchanged')
    expect(ot(A, D9), 'pending:1.00:-:-', 'request unchanged')


check('duplicate time slot is refused and nothing changes', slot_conflict)

print(f'{len(passed)} admin task record DB regressions passed; isolated database: {database}')
