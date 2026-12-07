-- 見積番号の採番で、ゴミ箱（論理削除）の見積も数える
--
-- これまでは deleted_at IS NULL の見積だけから「連番の最大 + 1」を出していたため、
-- その日の見積をゴミ箱へ入れると、新規作成で同じ番号（例: 261207-0001-001）がまた出ていた。
-- estimates.estimate_number の一意制約は論理削除済みにも効くので、その番号では保存できない。
-- 保存時の重複チェック（src/supabaseEstimates.js の checkDuplicateNumber）と同じく、削除済みも含めて数える。
--
-- あわせて、連番部分が数字でない番号があっても採番が止まらないようにする。

CREATE OR REPLACE FUNCTION public.get_next_estimate_seq(date_prefix text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  max_seq int4;
BEGIN
  SELECT COALESCE(MAX(CAST(split_part(estimate_number, '-', 2) AS int4)), 0) + 1
  INTO max_seq
  FROM public.estimates
  WHERE estimate_number LIKE date_prefix || '-%'
    AND split_part(estimate_number, '-', 2) ~ '^[0-9]{1,9}$';

  RETURN lpad(max_seq::text, 4, '0');
END;
$function$;

-- CREATE OR REPLACE は既存の権限を引き継ぐが、念のため anon からの実行を閉じたままにする
REVOKE EXECUTE ON FUNCTION public.get_next_estimate_seq(text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_next_estimate_seq(text) TO authenticated;
