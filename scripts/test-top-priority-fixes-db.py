"""Run SQL regressions for the 2026-12-08 top-priority fixes on a separate localhost PostgreSQL cluster.

Example: python scripts/test-top-priority-fixes-db.py --port 55432
Creates fresh databases with synthetic records; never accepts a remote host.
Covers:
  20261208000000_reorder_projects_rpc.sql
  20261208000100_subcontract_cost_effective_worker.sql
  20261208000200_estimate_save_optimistic_lock.sql
  20261208000300_drop_gemini_api_key.sql
  20261208000400_project_delete_impact.sql
"""
import argparse
import json
import os
import subprocess
import uuid
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
args = parser.parse_args()
if args.port == 5432:
    parser.error('Use a separate test cluster port, not 5432.')
root = Path(__file__).resolve().parents[1]
suffix = uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', str(args.port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']

MIG_REORDER = 'supabase/migrations/20261208000000_reorder_projects_rpc.sql'
MIG_SUBCOST = 'supabase/migrations/20261208000100_subcontract_cost_effective_worker.sql'
MIG_ESTIMATE = 'supabase/migrations/20261208000200_estimate_save_optimistic_lock.sql'
MIG_GEMINI = 'supabase/migrations/20261208000300_drop_gemini_api_key.sql'


def raw(sql, db):
    env = {**os.environ, 'PGOPTIONS': '-c lc_messages=C', 'LANGUAGE': 'en'}
    return subprocess.run(base + ['-d', db], input=sql, text=True, encoding='utf-8', errors='replace',
                          capture_output=True, env=env)


def uid(n):
    return f'00000000-0000-0000-0000-{n:012d}'


def make_runner(db):
    def run(sql, user=None, fail=None):
        """user（auth.users の UUID 末尾）としてログインした状態で実行する。user=None は anon。0 はスーパーユーザー。"""
        if user == 0:
            prefix = ''
        else:
            role = 'authenticated' if user else 'anon'
            prefix = f"SET ROLE {role}; SET request.jwt.claim.sub='{uid(user) if user else ''}';\n"
        result = raw(prefix + sql, db)
        if fail:
            assert result.returncode and fail in result.stderr, (sql, result.stdout, result.stderr)
        else:
            assert result.returncode == 0, (sql, result.stderr)
        return result.stdout.strip()
    return run


def apply(db, file):
    result = raw((root / file).read_text(encoding='utf-8'), db)
    assert result.returncode == 0, (file, result.stderr)


def expect(actual, wanted, label):
    assert actual == wanted, (label, actual, wanted)


passed = []


def check(name, action):
    action()
    passed.append(name)
    print('PASS', name, flush=True)


def create_db(name):
    db = f'{name}_{suffix}'
    assert raw(f'CREATE DATABASE {db}', 'postgres').returncode == 0
    return db


# =========================================================
# 1. 協力業者費（B）と現場の並べ替え（A）: 協力業者フィクスチャを土台にする
# =========================================================
ADMIN, OFFICE, FOREMAN, WORKER, VIEWER = 1, 2, 3, 4, 5
db1 = create_db('top_priority_sub')
run = make_runner(db1)
for file in ['tests/db/subcontractors-fixture.sql', 'supabase/migrations/20261112000000_subcontractors_phase_a.sql']:
    apply(db1, file)

# 個人アカウントの作業員（本番の 20261107020000 / 20261120000000 と同じ考え方の最小版）
#   職長アカウント（3）= 田中 職長（作業員 1）、作業員アカウント（4）= 鈴木 作業員（作業員 2）
run(f"""
CREATE TABLE public.worker_logins (auth_user_id uuid PRIMARY KEY, worker_id bigint NOT NULL);
INSERT INTO public.worker_logins VALUES ('{uid(FOREMAN)}', 1), ('{uid(WORKER)}', 2);
CREATE OR REPLACE FUNCTION public.current_worker_id() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public AS $$ SELECT worker_id FROM worker_logins WHERE auth_user_id = auth.uid(); $$;
CREATE OR REPLACE FUNCTION public.is_personal_worker() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public AS $$ SELECT public.current_staff_role() = 'worker' AND public.current_worker_id() IS NOT NULL; $$;
CREATE OR REPLACE FUNCTION public._effective_worker(
  p_worker_id bigint, p_worker_name text, OUT worker_id bigint, OUT worker_name text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_personal_worker() THEN
    SELECT w.id, NULLIF(btrim(w.name), '') INTO worker_id, worker_name
      FROM "Workers" w WHERE w.id = public.current_worker_id();
  ELSIF public.is_office_or_admin() THEN
    worker_id := p_worker_id;
    worker_name := NULLIF(btrim(p_worker_name), '');
  ELSE
    worker_id := NULL;
    worker_name := NULL;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._effective_worker(bigint, text) FROM anon, PUBLIC, authenticated;
""", 0)

SPOOF = "SELECT get_project_subcontract_cost(1, 1, '田中 職長')"
check('before: a worker who declares the foreman of another project gets the cost (the hole)',
      lambda: run(SPOOF, WORKER))

apply(db1, MIG_SUBCOST)
check('subcontract cost migration is re-runnable', lambda: apply(db1, MIG_SUBCOST))
cost = run('SELECT get_project_subcontract_cost(1, NULL, NULL)', ADMIN)
check('after: declaring another person as foreman is denied', lambda: run(SPOOF, WORKER, fail='権限がありません'))
check('after: the real foreman gets the cost even without declaring', lambda: expect(
    run('SELECT get_project_subcontract_cost(1, NULL, NULL)', FOREMAN), cost, 'foreman'))
check('after: the real foreman of project 2 is still allowed there', lambda: run(
    'SELECT get_project_subcontract_cost(2, NULL, NULL)', WORKER))
check('after: office can declare any worker', lambda: expect(
    run(SPOOF, OFFICE), cost, 'office'))
check('after: viewer is denied', lambda: run(SPOOF, VIEWER, fail='権限がありません'))
check('after: anon cannot execute', lambda: run(SPOOF, None, fail='permission denied'))

# ---------- 並べ替え ----------
run("""
ALTER TABLE public."Projects" ADD COLUMN "order" bigint, ADD COLUMN status text, ADD COLUMN show_on_home boolean;
INSERT INTO public."Projects" (id, name, foreman_worker_id) VALUES (3, '現場C', NULL), (4, '現場D', NULL);
UPDATE public."Projects" SET "order" = id, status = '予定', show_on_home = true;
ALTER TABLE public."Projects" ALTER COLUMN "order" SET NOT NULL, ADD CONSTRAINT "Projects_order_key" UNIQUE ("order");
""", 0)
apply(db1, MIG_REORDER)
check('reorder migration is re-runnable', lambda: apply(db1, MIG_REORDER))


def projects():
    return run('SELECT string_agg(id || \':\' || "order" || \':\' || status || \':\' || show_on_home, \',\' ORDER BY id) FROM "Projects"', 0)


# 別の端末で現場A を「完了」にした（この画面はまだ知らない）
run('UPDATE "Projects" SET status = \'完了\', show_on_home = false WHERE id = 1', 0)
# 画面: 現場D を先頭へ、施工中に移動（画面には 現場C が無い = 他の端末で追加されたもの）
check('office reorders in one call', lambda: run(
    "SELECT reorder_projects(ARRAY[4,2,1]::bigint[], 4, '施工中')", OFFICE))
check('only the moved project changes status; others keep the DB value; unknown projects go last',
      lambda: expect(projects(), '1:3:完了:false,2:2:予定:true,3:4:予定:true,4:1:施工中:true', 'after reorder'))
check('a second reorder with the same order changes nothing', lambda: (
    run("SELECT reorder_projects(ARRAY[4,2,1,3]::bigint[], NULL, '施工中')", ADMIN),
    expect(projects(), '1:3:完了:false,2:2:予定:true,3:4:予定:true,4:1:施工中:true', 'noop')))
check('worker cannot reorder', lambda: run(
    "SELECT reorder_projects(ARRAY[1,2,3,4]::bigint[], 1, '予定')", WORKER, fail='権限がありません'))
check('viewer cannot reorder', lambda: run(
    "SELECT reorder_projects(ARRAY[1,2,3,4]::bigint[], 1, '予定')", VIEWER, fail='権限がありません'))
check('anon cannot execute reorder', lambda: run(
    "SELECT reorder_projects(ARRAY[1,2,3,4]::bigint[], 1, '予定')", None, fail='permission denied'))
check('invalid status is rejected', lambda: run(
    "SELECT reorder_projects(ARRAY[1,2,3,4]::bigint[], 1, '削除')", OFFICE, fail='ステータスの指定が不正'))
check('a deleted moved project rolls everything back', lambda: (
    run("SELECT reorder_projects(ARRAY[1,2,3,4]::bigint[], 99, '予定')", OFFICE, fail='現場が見つかりません'),
    expect(projects(), '1:3:完了:false,2:2:予定:true,3:4:予定:true,4:1:施工中:true', 'unchanged')))
check('reverse order swaps every row without violating the unique key', lambda: (
    run("SELECT reorder_projects(ARRAY[3,1,2,4]::bigint[], 3, '見積')", OFFICE),
    expect(projects(), '1:2:完了:false,2:3:予定:true,3:1:見積:true,4:4:施工中:true', 'reversed')))

# ---------- 現場削除の影響件数 ----------
# 土台に無いテーブルは、関数が数える列だけで用意する（本番は ON DELETE CASCADE で現場と一緒に消える）
run("""
CREATE TABLE IF NOT EXISTS public."TaskRecords" (id bigserial PRIMARY KEY, project_id bigint);
CREATE TABLE IF NOT EXISTS public."ProjectTasks" (id bigserial PRIMARY KEY, "projectId" bigint);
CREATE TABLE IF NOT EXISTS public."OvertimeApprovals" (id bigserial PRIMARY KEY, project_id bigint);
CREATE TABLE IF NOT EXISTS public."WorkAllowanceApprovals" (id bigserial PRIMARY KEY, project_id bigint);
CREATE TABLE IF NOT EXISTS public."WorkerDailyDepartures" (id bigserial PRIMARY KEY, project_id bigint);
CREATE TABLE IF NOT EXISTS public."AssignmentCellComments" (id bigserial PRIMARY KEY, project_id bigint);
CREATE TABLE IF NOT EXISTS public."ProjectSuspensions" (id bigserial PRIMARY KEY, project_id bigint);
CREATE TABLE IF NOT EXISTS public.estimates (id bigserial PRIMARY KEY, project_id bigint);
DELETE FROM public."Assignments"; DELETE FROM public."SubcontractorRecords"; DELETE FROM public."SubcontractContracts";
INSERT INTO public."TaskRecords" (project_id) VALUES (1), (1), (2);
INSERT INTO public."Assignments" (date, "workerId", "projectId") VALUES ('2026-12-01', 1, 1);
INSERT INTO public."OvertimeApprovals" (project_id) VALUES (1);
INSERT INTO public."SubcontractorRecords" (project_id, date, company_name, worker_count) VALUES (1, '2026-12-01', 'A塗装', 2), (1, '2026-12-02', 'A塗装', 1);
INSERT INTO public.estimates (project_id) VALUES (1);
""", 0)
MIG_IMPACT = 'supabase/migrations/20261208000400_project_delete_impact.sql'
apply(db1, MIG_IMPACT)
check('delete impact migration is re-runnable', lambda: apply(db1, MIG_IMPACT))


def impact(user=OFFICE, fail=None):
    out = run('SELECT get_project_delete_impact(1)', user, fail=fail)
    return None if fail else json.loads(out)


check('delete impact counts records that cascade with the project', lambda: expect(
    {k: v for k, v in impact().items() if v}, {
        'task_records': 2, 'assignments': 1, 'overtime_approvals': 1,
        'subcontractor_records': 2, 'linked_estimates': 1}, 'impact'))
check('worker cannot read the delete impact', lambda: impact(WORKER, fail='権限がありません'))
check('anon cannot execute the delete impact', lambda: impact(None, fail='permission denied'))

# =========================================================
# 2. 見積の保存（C）: 見積フィクスチャを土台にする
# =========================================================
db2 = create_db('top_priority_est')
erun = make_runner(db2)
for file in ['tests/db/estimate-approval-fixture.sql', 'tests/db/estimate-approval-live-definitions.sql',
             'supabase/migrations/20261001000000_atomic_estimate_save_and_content_lock.sql',
             'supabase/migrations/20261001010000_estimate_display_settings.sql']:
    apply(db2, file)
apply(db2, MIG_ESTIMATE)
check('estimate migration is re-runnable', lambda: apply(db2, MIG_ESTIMATE))
check('only the new signature remains', lambda: expect(
    erun("SELECT count(*) FROM pg_proc WHERE proname = 'save_estimate_v3'", 0), '1', 'overloads'))


def literal(value):
    return "'" + json.dumps(value, ensure_ascii=False).replace("'", "''") + "'::jsonb"


def header(number, title='Latest content', total=110):
    return dict(estimate_number=number, customer_id=1, title=title, issue_date='2026-10-01',
                payment_terms='', tax_rate=0.1, show_net=True, show_subtotals=False,
                stamp_header='company', show_approver=False, staff_id=1,
                net_calc_type='perc', net_perc=95, total_with_tax=total)


SHEETS = [dict(id=None, title='Top')]
ITEMS = [dict(sheet_index=0, item_type='item', name='Detail', quantity=1, unit_price=100, amount=100)]


def save(estimate_id, title, expected=None, use_named=True, fail=None):
    eid = estimate_id or 'NULL'
    if use_named:
        exp = f"'{expected}'::timestamptz" if expected else 'NULL'
        sql = (f"SELECT public.save_estimate_v3(p_estimate_id => {eid}, p_header => {literal(header('261208-9001-001', title))}, "
               f"p_sheets => {literal(SHEETS)}, p_items => {literal(ITEMS)}, p_expected_updated_at => {exp});")
    else:
        # 古い画面と同じ呼び方（6 引数・楽観ロックなし）
        sql = (f"SELECT public.save_estimate_v3({eid}, {literal(header('261208-9001-001', title))}, "
               f"{literal(SHEETS)}, {literal(ITEMS)}, false, NULL);")
    out = erun(sql, 1, fail=fail)
    return None if fail else json.loads(out)


created = save(None, 'first')
est_id = created['id']
check('a new estimate returns updated_at', lambda: expect(bool(created.get('updated_at')), True, 'updated_at'))
# 画面A と画面B が同じ版を開いた
opened = created['updated_at']
saved_a = save(est_id, 'saved by A', expected=opened)
check('saving with the opened version succeeds and returns a newer version', lambda: expect(
    saved_a['updated_at'] != opened, True, 'newer'))
check('saving with a stale version is refused (B would overwrite A)', lambda: save(
    est_id, 'saved by B', expected=opened, fail='ほかの画面で保存'))
check('the refused save left A\'s content', lambda: expect(
    erun(f'SELECT title FROM estimates WHERE id = {est_id}', 0), 'saved by A', 'title'))
check('A can keep saving with the version it got back', lambda: save(
    est_id, 'saved by A again', expected=saved_a['updated_at']))
check('old screens (6 arguments, no version) still save', lambda: save(est_id, 'old screen', use_named=False))

# =========================================================
# 3. 旧 Gemini キーの列（D）
# =========================================================
db3 = create_db('top_priority_settings')
srun = make_runner(db3)
srun("CREATE TABLE public.system_settings (id integer PRIMARY KEY, company_name text, gemini_api_key text);"
     "INSERT INTO public.system_settings VALUES (1, 'test', NULL);", 0)
apply(db3, MIG_GEMINI)
check('gemini column is dropped and the migration is re-runnable', lambda: (
    apply(db3, MIG_GEMINI),
    expect(srun("SELECT count(*) FROM information_schema.columns WHERE table_name = 'system_settings' "
                "AND column_name = 'gemini_api_key'", 0), '0', 'column'),
    expect(srun('SELECT company_name FROM system_settings WHERE id = 1', 0), 'test', 'row kept')))

print(f'{len(passed)} top-priority DB regressions passed; isolated databases: {db1}, {db2}, {db3}')
