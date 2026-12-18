-- 有給の申請書の出力（docs/specs/paid-leave.md §13）。
-- 作業員のログインは Workers 表を読めず、事務所が代わりに決めた段の担当者名（office_staff）も読めないため、
-- 申請書に載せる「申請した人の所属部署」と「段ごとに決めた人の名前」を返す関数を足す。
-- 返すのは申請の表（paid_leave_requests）の RLS と同じ範囲: 事務・管理者はどの申請も、ほかの人は自分の申請と
-- 自分が承認者の申請（代理入力中の承認者が、一覧に見えている申請の申請書を出せるように）。見えない申請の行は返さない。

CREATE OR REPLACE FUNCTION public.get_paid_leave_form_data(p_request_ids bigint[])
RETURNS TABLE (
  request_id bigint, worker_id bigint, worker_name text, department_id bigint,
  step integer, decided_by_name text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_office boolean := public.is_office_or_admin();
  v_me bigint := public.current_employee_id();
BEGIN
  RETURN QUERY
  SELECT r.id, r.worker_id, btrim(w.name), w.department_id, s.step,
         CASE WHEN s.decision IS NULL THEN NULL
              ELSE COALESCE(
                (SELECT btrim(dw.name) FROM "Workers" dw WHERE dw.id = s.decided_by_worker_id),
                (SELECT btrim(st.name) FROM office_staff st WHERE st.auth_user_id = s.decided_by ORDER BY st.id LIMIT 1))
         END
    FROM paid_leave_requests r
    JOIN "Workers" w ON w.id = r.worker_id
    JOIN paid_leave_request_steps s ON s.request_id = r.id
   WHERE r.id = ANY (COALESCE(p_request_ids, ARRAY[]::bigint[]))
     AND (v_office OR r.worker_id = v_me OR public._is_paid_leave_approver(r.id))
   ORDER BY r.id, s.step;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_form_data(bigint[]) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_form_data(bigint[]) TO authenticated;
