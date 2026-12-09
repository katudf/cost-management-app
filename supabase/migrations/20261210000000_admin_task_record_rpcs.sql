-- =========================================================
-- 管理画面「実績入力」の日報の更新・削除を RPC にし、承認申請（残業・作業手当）を同期する
-- （docs/specs/early-overtime-travel.md 決定 #25 で、早出の実装と分けて直すと決めた不具合）
--
-- 【問題】
-- 実績入力（InputTab → useProjects の updateRecordField / removeRecord）は TaskRecords を直接 UPDATE / DELETE する。
-- 承認申請の同期は save_daily_report の中にしか無いので、日付・作業員・作業項目を変えたり行を消したりしても、
-- OvertimeApprovals / WorkAllowanceApprovals は元の作業員×日付×現場のまま残る。
-- 例: 作業員を A から B に付け替えると、A の承認待ちが残り、B には承認申請が立たない。
--
-- 【対処】
-- - admin_update_task_record(p_id, p_changes): 1 行の日付・作業項目・作業員・時間・内容を書き換え、
--   変更前と変更後の作業員×日付×現場で承認申請を同期する。
-- - admin_delete_task_record(p_id): 1 行を消し、その作業員×日付×現場で承認申請を同期する。
-- - どちらも office・admin だけが実行できる（関数の中で is_office_or_admin() を確かめ、EXECUTE も authenticated だけに渡す）。
--
-- 【同期の中身】
-- - 時間外: save_daily_report と同じ _sync_overtime_approval_from_records（20261130000000_early_overtime_conditions.sql）で、
--   保存済みの日報と出発時間（WorkerDailyDepartures）から承認が要る時間（残業＋承認が要る早出）と早出の内訳を求めて合わせる。
--   日付を変えると早出の承認の要否（トリガー task_records_set_early_overtime）が、作業員・日付を変えると
--   出発時間の行の移動・早出（トリガー task_records_refresh_departure）が変わりうるので、動かした行に残業が無くても両側を確かめる。
--   承認済みの扱いも既存の関数のまま: 承認が要る時間が 0 になれば申請を消し、承認した時間と変われば承認待ちに戻す。
--   作業員・日付を変えた先には新しく承認待ちを立てる（承認は作業員×日付ごとなので、A の承認を B に引き継がない）。
--   時間外の理由は、移した先に申請が無ければ元の申請の理由を引き継ぐ。
-- - 作業手当: 既存の _sync_work_allowance_approval に、保存済みの日報で work_allowance の付いた作業項目の名前を渡す
--   （作業員画面が送る allowance_task_names と同じ「手当の付いた、入力のある作業項目」）。
-- - 承認が要る時間が今の申請と同じなら時間外の申請に触れない（早出の内訳だけは版を進めずに直す）。
--   動かした・消した行に作業手当が無ければ作業手当の申請に触れない（合計が変わらないのに申請の updated_at を進めると、
--   職長が画面で見た版と食い違い、承認が「他の人が直した」で止まるため）。
-- - 作業員名が空の行（入力途中）には申請を立てない。
--
-- 【save_daily_report との違い】
-- save_daily_report は同期に失敗しても日報の保存を取り消さない（オフラインで書いた作業員の入力を失わないため）。
-- 管理画面は 1 項目ずつその場で保存し、失敗すれば画面を元に戻して知らせるので、日報と申請を同じトランザクションで
-- まとめて取り消す（日報だけ変わって申請が食い違ったまま残る状態を作らない）。
--
-- 【適用】20261130000000（早出の条件）の後。再実行できる（CREATE OR REPLACE）。
-- 【巻き戻し】DROP FUNCTION public.admin_update_task_record(bigint, jsonb), public.admin_delete_task_record(bigint),
--   public._sync_task_record_approvals(bigint, text, date, boolean, boolean, text);
--   画面（useProjects.js）は TaskRecords の直接更新に戻す。
-- =========================================================

-- ---------------------------------------------------------
-- 内部: 1 つの作業員×日付×現場の承認申請を、保存済みの日報に合わせる
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sync_task_record_approvals(
  p_project_id bigint, p_worker_name text, p_date date,
  p_overtime boolean, p_allowance boolean, p_reason text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_total numeric;
  v_requested numeric;
  v_found boolean;
BEGIN
  IF p_project_id IS NULL OR p_date IS NULL OR COALESCE(btrim(p_worker_name), '') = '' THEN
    RETURN;
  END IF;

  IF p_overtime THEN
    v_total := public._late_overtime_total(p_project_id, p_worker_name, p_date);
    SELECT o.requested_hours INTO v_requested FROM public."OvertimeApprovals" o
     WHERE o.project_id = p_project_id AND o.worker_name = p_worker_name AND o.date = p_date;
    v_found := FOUND;
    IF (v_found AND v_requested IS DISTINCT FROM v_total) OR (NOT v_found AND v_total > 0) THEN
      PERFORM public._sync_overtime_approval_from_records(p_project_id, p_worker_name, p_date, p_reason);
    ELSIF v_found THEN
      -- 承認が要る時間は同じ。早出の内訳だけ合わせる（版は進めない）
      UPDATE public."OvertimeApprovals" o
         SET requested_early_hours = LEAST(public._unapproved_early_total(p_project_id, p_worker_name, p_date), o.requested_hours)
       WHERE o.project_id = p_project_id AND o.worker_name = p_worker_name AND o.date = p_date
         AND o.requested_early_hours IS DISTINCT FROM
             LEAST(public._unapproved_early_total(p_project_id, p_worker_name, p_date), o.requested_hours);
    END IF;
  END IF;

  IF p_allowance THEN
    PERFORM public._sync_work_allowance_approval(
      p_project_id, p_worker_name, p_date,
      ARRAY(
        SELECT DISTINCT pt.name
          FROM public."TaskRecords" t
          JOIN public."ProjectTasks" pt ON pt.id = t.project_task_id
         WHERE t.project_id = p_project_id
           AND t.worker_name = p_worker_name
           AND t.date = p_date
           AND COALESCE(t.work_allowance, false)
         ORDER BY pt.name
      )
    );
  END IF;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public._sync_task_record_approvals(bigint, text, date, boolean, boolean, text)
  FROM anon, PUBLIC, authenticated;

-- ---------------------------------------------------------
-- 実績入力: 日報 1 行の更新
--   p_changes に入れたキーだけ書き換える: date / project_task_id / worker_name / hours / note
--   戻り値は更新後の行
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_task_record(p_id bigint, p_changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_old public."TaskRecords"%ROWTYPE;
  v_new public."TaskRecords"%ROWTYPE;
  v_reason text;
  v_moved boolean;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '日報を直す権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) k
                 WHERE k NOT IN ('date', 'project_task_id', 'worker_name', 'hours', 'note'))
     OR (p_changes ? 'date' AND NULLIF(p_changes->>'date', '') IS NULL)
     OR (p_changes ? 'project_task_id' AND NULLIF(p_changes->>'project_task_id', '') IS NULL) THEN
    RAISE EXCEPTION '日報の保存内容が不正です。' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_old FROM public."TaskRecords" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'この日報は既に削除されています。画面を読み込み直してください。' USING ERRCODE = 'P0002';
  END IF;

  -- 作業項目は同じ現場のものに限る
  IF p_changes ? 'project_task_id' AND NOT EXISTS (
       SELECT 1 FROM public."ProjectTasks"
        WHERE id = (p_changes->>'project_task_id')::bigint AND "projectId" = v_old.project_id) THEN
    RAISE EXCEPTION 'この現場の作業項目ではありません。' USING ERRCODE = '22023';
  END IF;

  BEGIN
    UPDATE public."TaskRecords" t SET
      date            = CASE WHEN p_changes ? 'date' THEN (p_changes->>'date')::date ELSE t.date END,
      project_task_id = CASE WHEN p_changes ? 'project_task_id' THEN (p_changes->>'project_task_id')::bigint ELSE t.project_task_id END,
      worker_name     = CASE WHEN p_changes ? 'worker_name' THEN COALESCE(p_changes->>'worker_name', '') ELSE t.worker_name END,
      hours           = CASE WHEN p_changes ? 'hours' THEN COALESCE((p_changes->>'hours')::float8, 0) ELSE t.hours END,
      note            = CASE WHEN p_changes ? 'note' THEN COALESCE(p_changes->>'note', '') ELSE t.note END
    WHERE t.id = p_id
    RETURNING * INTO v_new;
  EXCEPTION WHEN unique_violation THEN
    -- task_records_worker_slot_key: 同じ作業員・日付・作業項目・開始時刻の行が既にある
    RAISE EXCEPTION '同じ作業員・日付・作業項目・開始時刻の日報が既にあります。' USING ERRCODE = '23505';
  END;

  v_moved := v_old.worker_name IS DISTINCT FROM v_new.worker_name OR v_old.date IS DISTINCT FROM v_new.date;

  IF v_moved THEN
    -- 移した先に申請が無いときだけ、元の申請の理由を引き継ぐ（_sync_overtime_approval は渡した理由で上書きするため）
    IF NOT EXISTS (SELECT 1 FROM public."OvertimeApprovals" o
                    WHERE o.project_id = v_new.project_id AND o.worker_name = v_new.worker_name AND o.date = v_new.date) THEN
      SELECT o.reason INTO v_reason FROM public."OvertimeApprovals" o
       WHERE o.project_id = v_old.project_id AND o.worker_name = v_old.worker_name AND o.date = v_old.date;
    END IF;
    -- 変更前（行が抜けた側）
    PERFORM public._sync_task_record_approvals(
      v_old.project_id, v_old.worker_name, v_old.date, true, COALESCE(v_old.work_allowance, false), NULL);
    -- 変更後（行が入った側）
    PERFORM public._sync_task_record_approvals(
      v_new.project_id, v_new.worker_name, v_new.date, true, COALESCE(v_new.work_allowance, false), v_reason);
  ELSIF v_old.project_task_id IS DISTINCT FROM v_new.project_task_id AND COALESCE(v_new.work_allowance, false) THEN
    -- 作業項目だけ変えた: 残業の合計は変わらない。作業手当の作業項目の名前だけ変わる
    PERFORM public._sync_task_record_approvals(
      v_new.project_id, v_new.worker_name, v_new.date, false, true, NULL);
  END IF;

  RETURN to_jsonb(v_new);
END;
$function$;

-- ---------------------------------------------------------
-- 実績入力: 日報 1 行の削除。既に無ければ何もしない（結果は同じ）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_delete_task_record(p_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_old public."TaskRecords"%ROWTYPE;
BEGIN
  IF NOT public.is_office_or_admin() THEN
    RAISE EXCEPTION '日報を削除する権限がありません。' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public."TaskRecords" WHERE id = p_id RETURNING * INTO v_old;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM public._sync_task_record_approvals(
    v_old.project_id, v_old.worker_name, v_old.date, true, COALESCE(v_old.work_allowance, false), NULL);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.admin_update_task_record(bigint, jsonb) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.admin_delete_task_record(bigint) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_task_record(bigint, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_task_record(bigint) TO authenticated;
