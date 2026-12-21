"""Run the estimate fixed-fee (法定福利費・安全費) SQL regressions on a separate localhost PostgreSQL cluster.

Example: python scripts/test-estimate-fixed-fees-db.py --port 55432
Creates a fresh database with synthetic records; never accepts a remote host.
Covers supabase/migrations/20261223000000_estimate_fixed_fees.sql:
  - save_estimate_v3 accepts show_fixed_fees / fixed_fee_config and checks the total with ITEM + FIXED rows
  - a header without the new keys (older screens) keeps the stored values
  - update_estimate_fixed_fee_defaults is allowed for office/admin only and validates the rates
"""
import argparse
import json
import subprocess
import uuid
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
args = parser.parse_args()
if args.port == 5432:
    parser.error('Use a separate test cluster port, not 5432.')
root = Path(__file__).resolve().parents[1]
database = 'estimate_fixed_fee_test_' + uuid.uuid4().hex[:12]
base = ['psql', '-X', '-h', '127.0.0.1', '-p', str(args.port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq']


def raw(sql, db=database):
    return subprocess.run(base + ['-d', db], input=sql, text=True, encoding='utf-8', capture_output=True)


def query(sql, staff=1, fail=None):
    jwt = f'00000000-0000-0000-0000-{staff:012d}' if staff else ''
    result = raw(f"SET ROLE authenticated; SET request.jwt.claim.sub='{jwt}';\n" + sql)
    if fail:
        assert result.returncode and fail in result.stderr, (sql, result.stdout, result.stderr)
    else:
        assert result.returncode == 0, (sql, result.stderr)
    return result.stdout.strip()


def literal(value):
    return "'" + json.dumps(value, ensure_ascii=False).replace("'", "''") + "'::jsonb"


CONFIG = {'labor_rate': 45, 'safety_rate': 1.5, 'safety_name': '安全費', 'welfare_name': '法定福利費',
          'welfare_rows': [{'name': '雇用保険料', 'rate': 0.9, 'mode': 'auto', 'amount': None}]}


def header(number, total, **extra):
    h = dict(estimate_number=number, customer_id=1, title='Fixed fee', issue_date='2026-12-23',
             payment_terms='', tax_rate=0.1, show_net=False, show_subtotals=False,
             stamp_header='company', show_approver=True, staff_id=1,
             net_calc_type='perc', net_perc=95, total_with_tax=total)
    h.update(extra)
    return h


sheets = [dict(id=None, title=None)]
detail = dict(sheet_index=0, item_type='item', name='塗装', quantity=1, unit_price=1000000, amount=1000000)
fees = [dict(sheet_index=0, item_type='fixed', category_symbol='__safety__', name='安全費',
             quantity=1, unit='式', unit_price=15000, amount=15000),
        dict(sheet_index=0, item_type='fixed', category_symbol='__welfare__', name='法定福利費',
             quantity=1, unit='式', unit_price=4050, amount=4050)]
SUBTOTAL = 1000000 + 15000 + 4050
TOTAL = SUBTOTAL + SUBTOTAL // 10


def save_sql(estimate_id, data, items, ss=sheets):
    return (f"SELECT public.save_estimate_v3({estimate_id or 'NULL'}, {literal(data)}, {literal(ss)}, "
            f"{literal(items)}, false, NULL);")


passed = []


def check(name, action):
    action()
    passed.append(name)
    print('PASS', name, flush=True)


assert raw(f'CREATE DATABASE {database}', db='postgres').returncode == 0
try:
    for file in ['tests/db/estimate-approval-fixture.sql', 'tests/db/estimate-approval-live-definitions.sql',
                 'supabase/migrations/20261001000000_atomic_estimate_save_and_content_lock.sql',
                 'supabase/migrations/20261001010000_estimate_display_settings.sql',
                 'supabase/migrations/20261208000200_estimate_save_optimistic_lock.sql']:
        result = raw((root / file).read_text(encoding='utf-8'))
        assert result.returncode == 0, (file, result.stderr)
    # The approval fixture has no system_settings / is_office_or_admin(); add the parts this migration uses.
    result = raw("""
CREATE TABLE public.system_settings (id integer PRIMARY KEY, hourly_wage integer NOT NULL DEFAULT 3500,
  updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.system_settings (id) VALUES (1);
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY system_settings_admin_all ON public.system_settings FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY system_settings_select_staff ON public.system_settings FOR SELECT TO authenticated USING (true);
GRANT ALL ON public.system_settings TO authenticated;
CREATE OR REPLACE FUNCTION public.is_office_or_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO 'public' AS $$ SELECT COALESCE(public.is_admin() OR public.current_staff_role() = 'office', false); $$;
""")
    assert result.returncode == 0, result.stderr
    result = raw((root / 'supabase/migrations/20261223000000_estimate_fixed_fees.sql').read_text(encoding='utf-8'))
    assert result.returncode == 0, result.stderr

    created = json.loads(query(save_sql(None, header('261223-9001-001', TOTAL, show_fixed_fees=True,
                                                     fixed_fee_config=CONFIG), [detail] + fees)))
    eid = created['id']
    check('new estimate saves the fee rows and the rate snapshot', lambda: query(
        f"SELECT 1/(CASE WHEN total_with_tax={TOTAL} AND show_fixed_fees AND fixed_fee_config->>'labor_rate'='45' "
        f"AND (SELECT count(*) FROM estimate_items WHERE estimate_id={eid} AND item_type='fixed')=2 "
        f"THEN 1 ELSE 0 END) FROM estimates WHERE id={eid}"))

    check('total that leaves out the fee rows is rejected', lambda: query(
        save_sql(eid, header('261223-9001-001', 1100000, show_fixed_fees=True, fixed_fee_config=CONFIG),
                 [detail] + fees), fail='表紙の合計と明細の合計が一致していません'))

    check('header without the new keys keeps the stored snapshot', lambda: (
        query(save_sql(eid, header('261223-9001-001', TOTAL), [detail] + fees)),
        query(f"SELECT 1/(CASE WHEN fixed_fee_config IS NOT NULL AND show_fixed_fees THEN 1 ELSE 0 END) "
              f"FROM estimates WHERE id={eid}")))

    check('turning the fees off clears the snapshot', lambda: (
        query(save_sql(eid, header('261223-9001-001', 1100000, show_fixed_fees=True, fixed_fee_config=None),
                       [detail])),
        query(f"SELECT 1/(CASE WHEN fixed_fee_config IS NULL THEN 1 ELSE 0 END) FROM estimates WHERE id={eid}")))

    check('legacy fixed rows without an amount do not change the total', lambda: query(
        save_sql(eid, header('261223-9001-001', 1100000),
                 [detail, dict(sheet_index=0, item_type='fixed', name='安全費', quantity=1)])))

    check('a non-object snapshot is rejected', lambda: query(
        save_sql(None, header('261223-9002-001', 1100000, fixed_fee_config=[1]), [detail]),
        fail='法定福利費・安全費の設定の形が正しくありません'))

    good = literal(CONFIG)
    check('office can save the defaults', lambda: (
        query(f"SELECT public.update_estimate_fixed_fee_defaults({good});", staff=1),
        query("SELECT 1/(CASE WHEN est_fixed_fee_defaults->>'safety_rate'='1.5' THEN 1 ELSE 0 END) "
              "FROM system_settings WHERE id=1")))
    check('admin can save the defaults', lambda: query(
        f"SELECT public.update_estimate_fixed_fee_defaults({good});", staff=4))
    check('viewer cannot save the defaults', lambda: query(
        f"SELECT public.update_estimate_fixed_fee_defaults({good});", staff=5,
        fail='事務と管理者だけ'))
    check('anonymous cannot save the defaults', lambda: query(
        f"SELECT public.update_estimate_fixed_fee_defaults({good});", staff=0, fail='事務と管理者だけ'))
    check('a rate over 100 is rejected', lambda: query(
        f"SELECT public.update_estimate_fixed_fee_defaults({literal({**CONFIG, 'labor_rate': 120})});",
        fail='率は 0〜100'))
    check('a rate given as text is rejected', lambda: query(
        f"SELECT public.update_estimate_fixed_fee_defaults({literal({**CONFIG, 'safety_rate': '1.5'})});",
        fail='率は 0〜100'))
    check('office still cannot update system_settings directly', lambda: (
        query("UPDATE system_settings SET hourly_wage=1 WHERE id=1;", staff=1),
        query("SELECT 1/(CASE WHEN hourly_wage=3500 THEN 1 ELSE 0 END) FROM system_settings WHERE id=1")))
finally:
    raw(f'DROP DATABASE IF EXISTS {database} WITH (FORCE)', db='postgres')

print(f'{len(passed)} checks passed')
