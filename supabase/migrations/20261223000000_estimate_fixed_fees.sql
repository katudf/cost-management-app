-- 見積の法定福利費・安全費を自動で計算する（見積書管理 › 設定タブ）。
--   1. system_settings.est_fixed_fee_defaults : 設定タブの料率（労務費率・保険ごとの料率と自動／手動・安全費率・行の名称）。
--      事務も編集できるよう、書き込みは update_estimate_fixed_fee_defaults() に限る（system_settings の RLS は管理者だけ）。
--   2. estimates.fixed_fee_config : 見積を作った時点の料率の写し。NULL の見積（この機能より前・Excel取込）は自動計算しない。
--      金額はトップシート末尾の FIXED 行（category_symbol '__safety__' / '__welfare__'）として保存する。
--   3. save_estimate_v3 : 表紙の 2 列を受け付け、税込合計の確かめを「ITEM＋FIXED の合計」に変える。
--      この機能より前の FIXED 行は金額が NULL なので、合計は変わらない。
-- 計算式は src/utils/fixedFees.js だけに置く（DB は保存された行の合計を確かめるだけ）。

ALTER TABLE public.system_settings ADD COLUMN IF NOT EXISTS est_fixed_fee_defaults jsonb;
ALTER TABLE public.estimates ADD COLUMN IF NOT EXISTS fixed_fee_config jsonb;

-- ---------------------------------------------------------
-- 1. 設定タブの保存（事務・管理者）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_estimate_fixed_fee_defaults(p_settings jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '法定福利費・安全費の設定を変えられるのは事務と管理者だけです。' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_settings->'welfare_rows') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_settings->'labor_rate') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_settings->'safety_rate') IS DISTINCT FROM 'number'
     OR (p_settings->>'labor_rate')::numeric NOT BETWEEN 0 AND 100
     OR (p_settings->>'safety_rate')::numeric NOT BETWEEN 0 AND 100 THEN
    RAISE EXCEPTION '率は 0〜100 の数で入れてください。';
  END IF;
  UPDATE public.system_settings
     SET est_fixed_fee_defaults = p_settings, updated_at = now()
   WHERE id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'システム設定の行が見つかりません。'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.update_estimate_fixed_fee_defaults(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_estimate_fixed_fee_defaults(jsonb) TO authenticated;

-- ---------------------------------------------------------
-- 3. 見積の保存（20261208000200 版に fixed_fee_config / show_fixed_fees と FIXED 行の合計を足す）
--   表紙にキーが無い（古い画面からの保存）ときは、2 列とも今の値を残す。
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_estimate_v3(
  p_estimate_id bigint, p_header jsonb, p_sheets jsonb, p_items jsonb,
  p_submit boolean DEFAULT false, p_approver_staff_id integer DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_header public.estimates;
  v_id bigint;
  v_result jsonb;
  v_sum numeric;
  v_total numeric;
  v_current_updated_at timestamptz;
  v_updated_at timestamptz;
  v_has_config boolean := p_header ? 'fixed_fee_config';
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.is_admin() OR public.current_staff_role()='office', false) THEN
    RAISE EXCEPTION '権限がありません';
  END IF;
  IF jsonb_typeof(p_header) IS DISTINCT FROM 'object' OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_header) k WHERE k NOT IN ('estimate_number', 'customer_id', 'customer_honorific', 'title', 'site_location', 'work_period', 'issue_date', 'valid_until', 'payment_terms', 'notes', 'tax_rate', 'show_net', 'show_subtotals', 'stamp_header', 'show_approver', 'show_reform_logo', 'staff_id', 'net_calc_type', 'net_perc', 'net_amount', 'total_with_tax', 'project_id', 'show_fixed_fees', 'fixed_fee_config')
  ) THEN RAISE EXCEPTION '保存対象外の表紙フィールドが含まれています。'; END IF;
  IF v_has_config AND jsonb_typeof(p_header->'fixed_fee_config') NOT IN ('object', 'null') THEN
    RAISE EXCEPTION '法定福利費・安全費の設定の形が正しくありません。';
  END IF;
  v_header := jsonb_populate_record(NULL::public.estimates, p_header);
  IF v_header.estimate_number !~ '^\d{6}-\d{4}-\d{3}$'
     OR v_header.estimate_number IS NULL OR v_header.customer_id IS NULL
     OR COALESCE(btrim(v_header.title),'')='' OR v_header.issue_date IS NULL
     OR v_header.payment_terms IS NULL OR v_header.tax_rate IS NULL OR v_header.tax_rate < 0 THEN
    RAISE EXCEPTION '顧客・工事名・見積番号・日付・支払条件・税率を確認してください。';
  END IF;
  IF p_submit AND NOT EXISTS (SELECT 1 FROM public.office_staff WHERE id=p_approver_staff_id AND is_approver) THEN
    RAISE EXCEPTION '有効な承認者を選択してください。';
  END IF;
  IF p_estimate_id IS NULL THEN
    INSERT INTO public.estimates (estimate_number, customer_id, customer_honorific, title, site_location, work_period, issue_date, valid_until, payment_terms, notes, tax_rate, show_net, show_subtotals, stamp_header, show_approver, show_reform_logo, staff_id, net_calc_type, net_perc, net_amount, total_with_tax, project_id, show_fixed_fees, fixed_fee_config) VALUES (v_header.estimate_number, v_header.customer_id, v_header.customer_honorific, v_header.title, v_header.site_location, v_header.work_period, v_header.issue_date, v_header.valid_until, v_header.payment_terms, v_header.notes, v_header.tax_rate, v_header.show_net, v_header.show_subtotals, v_header.stamp_header, true, COALESCE(v_header.show_reform_logo, false), v_header.staff_id, v_header.net_calc_type, v_header.net_perc, v_header.net_amount, v_header.total_with_tax, v_header.project_id, COALESCE(v_header.show_fixed_fees, true), v_header.fixed_fee_config) RETURNING id INTO v_id;
  ELSE
    SELECT id, updated_at INTO v_id, v_current_updated_at FROM public.estimates WHERE id=p_estimate_id AND status='draft' AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '保存できる下書き見積が見つかりません。'; END IF;
    IF p_expected_updated_at IS NOT NULL AND v_current_updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'この見積は、開いたあとにほかの画面で保存されています。上書きを防ぐため保存を止めました。見積を開き直してから編集してください。'
        USING ERRCODE = 'PT409';
    END IF;
    UPDATE public.estimates SET estimate_number = v_header.estimate_number,
      customer_id = v_header.customer_id,
      customer_honorific = v_header.customer_honorific,
      title = v_header.title,
      site_location = v_header.site_location,
      work_period = v_header.work_period,
      issue_date = v_header.issue_date,
      valid_until = v_header.valid_until,
      payment_terms = v_header.payment_terms,
      notes = v_header.notes,
      tax_rate = v_header.tax_rate,
      show_net = v_header.show_net,
      show_subtotals = v_header.show_subtotals,
      stamp_header = v_header.stamp_header,
      show_approver = true,
      show_reform_logo = COALESCE(v_header.show_reform_logo, false),
      staff_id = v_header.staff_id,
      net_calc_type = v_header.net_calc_type,
      net_perc = v_header.net_perc,
      net_amount = v_header.net_amount,
      total_with_tax = v_header.total_with_tax,
      project_id = v_header.project_id,
      show_fixed_fees = COALESCE(v_header.show_fixed_fees, show_fixed_fees),
      fixed_fee_config = CASE WHEN v_has_config THEN v_header.fixed_fee_config ELSE fixed_fee_config END
      WHERE id=v_id;
  END IF;
  v_result := public.save_estimate_items_v2(v_id, p_sheets, p_items);
  SELECT COALESCE(sum(amount),0) INTO v_sum FROM public.estimate_items
    WHERE estimate_id=v_id AND sheet_id=(v_result->'sheet_ids'->>0)::uuid AND item_type IN ('item', 'fixed');
  v_total := v_sum + floor(v_sum * v_header.tax_rate);
  IF v_header.total_with_tax IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION '表紙の合計と明細の合計が一致していません。';
  END IF;
  IF p_submit THEN
    PERFORM set_config('app.estimates_save_rpc','1',true);
    UPDATE public.estimates SET status='pending', approver_staff_id=p_approver_staff_id WHERE id=v_id;
    PERFORM set_config('app.estimates_save_rpc','0',true);
  END IF;
  SELECT updated_at INTO v_updated_at FROM public.estimates WHERE id=v_id;
  RETURN v_result || jsonb_build_object('id',v_id,'status',CASE WHEN p_submit THEN 'pending' ELSE 'draft' END,
                                        'updated_at',v_updated_at);
END;
$$;
REVOKE ALL ON FUNCTION public.save_estimate_v3(bigint,jsonb,jsonb,jsonb,boolean,integer,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_estimate_v3(bigint,jsonb,jsonb,jsonb,boolean,integer,timestamptz) TO authenticated;

NOTIFY pgrst, 'reload schema';
