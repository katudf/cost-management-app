-- 休みの入り口の統合（docs/specs/paid-leave.md §11）。
-- 日報の「この日の休み」と事前の申請を、作業員画面の「休み」画面 1 つにまとめる。保存は save_worker_day_leave に寄せる。
-- 1. save_worker_day_leave: 理由を受け取る。社員につながった閲覧の担当者も自分の分を入れられる。今日以後の有給は残り不足で止める（G2a）。作業員本人の日付は過去 60 日〜1 年先（G9）
-- 2. 同期トリガー（_paid_leave_on_assignment_added）: 申請に理由を付ける
-- 3. paid_leave_requests.requested_by_name: 入れた人の名前（承認者に「代理（〇〇さんが入力）」と出す。G8）
-- 4. get_paid_leave_approval_queue: requested_by_name を返す
-- 承認済みの有給を当日以後に本人が消せないこと（G6）は、今の _paid_leave_on_assignment_removed がすでに止めている。

-- ---------- 1. 入れた人の名前 ----------
ALTER TABLE public.paid_leave_requests ADD COLUMN IF NOT EXISTS requested_by_name text;
COMMENT ON COLUMN public.paid_leave_requests.requested_by_name IS '申請を入れた人の名前（担当者名、なければ作業員名）。入れたときの名前を残す';

CREATE OR REPLACE FUNCTION public._paid_leave_requests_set_requester_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.requested_by IS NOT NULL AND NEW.requested_by_name IS NULL THEN
    NEW.requested_by_name := COALESCE(
      (SELECT s.name FROM office_staff s WHERE s.auth_user_id = NEW.requested_by ORDER BY s.id LIMIT 1),
      (SELECT w.name FROM "Workers" w WHERE w.id = public.current_worker_id()));
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_requests_set_requester_name() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_paid_leave_requests_requester_name ON public.paid_leave_requests;
CREATE TRIGGER trg_paid_leave_requests_requester_name
  BEFORE INSERT ON public.paid_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._paid_leave_requests_set_requester_name();

UPDATE public.paid_leave_requests r
   SET requested_by_name = (SELECT s.name FROM public.office_staff s WHERE s.auth_user_id = r.requested_by ORDER BY s.id LIMIT 1)
 WHERE r.requested_by IS NOT NULL AND r.requested_by_name IS NULL;

-- ---------- 2. 同期トリガー: 申請に理由を付ける ----------
CREATE OR REPLACE FUNCTION public._paid_leave_on_assignment_added(p_assignment_id bigint, p_worker_id bigint, p_date date, p_part text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing bigint;
  v_other paid_leave_requests%ROWTYPE;
  v_restore paid_leave_requests%ROWTYPE;
  v_source text;
  v_insufficient boolean;
  v_days numeric := CASE WHEN p_part = 'full' THEN 1.0 ELSE 0.5 END;
BEGIN
  IF p_worker_id IS NULL OR p_date IS NULL
     OR NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = p_worker_id AND w.subcontractor_id IS NULL) THEN
    RETURN;
  END IF;
  -- 申請を始めた日より前の行（システムより前の記録）は申請にしない
  IF p_date < (SELECT s.paid_leave_requests_start_on FROM system_settings s WHERE s.id = 1) THEN
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('paid_leave:' || p_worker_id::text, 0));

  -- 同じ日・同じ時間帯の申請があれば結びつける（事前の申請が承認待ちのうちに日報から入れた、など）
  SELECT r.id INTO v_existing FROM paid_leave_requests r
   WHERE r.worker_id = p_worker_id AND r.leave_date = p_date AND r.part = p_part AND r.status IN ('pending', 'approved')
   LIMIT 1;
  IF v_existing IS NOT NULL THEN
    UPDATE paid_leave_requests SET assignment_id = p_assignment_id
     WHERE id = v_existing AND (assignment_id IS NULL OR NOT EXISTS (SELECT 1 FROM "Assignments" WHERE id = assignment_id));
    RETURN;
  END IF;

  -- 時間帯が重なる別の申請（終日と半日）。配置表に行のない承認待ちの事前の申請は、入れた行の方に置き換える（取り下げ）。
  -- それ以外（承認済み・行のある申請）は重ねられないので止める
  FOR v_other IN
    SELECT * FROM paid_leave_requests r
     WHERE r.worker_id = p_worker_id AND r.leave_date = p_date AND r.status IN ('pending', 'approved')
       AND (r.part = 'full' OR p_part = 'full')
     FOR UPDATE
  LOOP
    IF v_other.status = 'pending'
       AND (v_other.assignment_id IS NULL OR NOT EXISTS (SELECT 1 FROM "Assignments" WHERE id = v_other.assignment_id)) THEN
      UPDATE paid_leave_requests
         SET status = 'withdrawn', current_step = NULL, decided_at = now(), assignment_id = NULL,
             cancel_reason = '日報・配置表で別の時間帯の有給を入れたため取り下げ'
       WHERE id = v_other.id;
    ELSE
      RAISE EXCEPTION '% には、もう%の有給（%）があります。先に取り下げるか取り消してください。',
        p_date, CASE v_other.part WHEN 'full' THEN '終日' WHEN 'am' THEN '午前' ELSE '午後' END,
        CASE v_other.status WHEN 'pending' THEN '承認待ち' ELSE '承認済み' END
        USING ERRCODE = '23505';
    END IF;
  END LOOP;

  -- 行を消して取り下げ・取り消しになった申請を、同じ行を入れ直したら元に戻す（配置表の「元に戻す」・切り取り→貼り付け）
  SELECT * INTO v_restore FROM paid_leave_requests r
   WHERE r.worker_id = p_worker_id AND r.leave_date = p_date AND r.part = p_part AND r.ended_by_removal
     AND r.status IN ('withdrawn', 'cancelled')
   ORDER BY r.decided_at DESC NULLS LAST, r.id DESC
   LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    IF v_restore.status = 'cancelled' THEN
      UPDATE paid_leave_requests
         SET status = 'approved', assignment_id = p_assignment_id, ended_by_removal = false,
             cancel_reason = NULL, cancelled_by = NULL
       WHERE id = v_restore.id;
      PERFORM public._allocate_paid_leave_usage(v_restore.id);
    ELSE
      UPDATE paid_leave_requests
         SET status = 'pending', assignment_id = p_assignment_id, ended_by_removal = false, decided_at = NULL,
             current_step = COALESCE((SELECT min(s.step) FROM paid_leave_request_steps s
                                       WHERE s.request_id = v_restore.id AND s.decision IS NULL), 1)
       WHERE id = v_restore.id;
    END IF;
    RETURN;
  END IF;

  v_source := CASE WHEN p_worker_id IS NOT DISTINCT FROM public.current_employee_id() THEN 'daily_report' ELSE 'admin' END;
  v_insufficient := public._paid_leave_available(p_worker_id, p_date) < v_days;
  -- 理由は「休み」画面の保存（save_worker_day_leave）が、この取引の中だけの設定で渡す
  PERFORM public._create_paid_leave_request(p_worker_id, p_date, p_part, v_source,
    NULLIF(btrim(COALESCE(current_setting('app.paid_leave_reason', true), '')), ''), p_assignment_id, v_insufficient);
END;
$$;


REVOKE EXECUTE ON FUNCTION public._paid_leave_on_assignment_added(bigint, bigint, date, text) FROM anon, authenticated, PUBLIC;

-- ---------- 3. 休みの保存 ----------
DROP FUNCTION IF EXISTS public.save_worker_day_leave(bigint, text, date, jsonb);

CREATE OR REPLACE FUNCTION public.save_worker_day_leave(
  p_worker_id bigint, p_worker_name text, p_date date, p_entries jsonb, p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
  v_entries jsonb := COALESCE(p_entries, '[]'::jsonb);
  v_entry jsonb;
  v_title text;
  v_part text;
  v_sub date;
  v_parts text[] := ARRAY[]::text[];
  v_keep bigint[] := ARRAY[]::bigint[];
  v_kept bigint;
  v_used numeric;
  v_new numeric;
  v_order bigint;
  v_result jsonb;
  v_office boolean := public.is_office_or_admin();
  v_today date := public._today_jst();
  v_start date := (SELECT s.paid_leave_requests_start_on FROM system_settings s WHERE s.id = 1);
  v_available numeric;
BEGIN
  IF public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false) THEN
    SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
      FROM public._effective_worker(p_worker_id, p_worker_name) e;
  ELSIF p_worker_id IS NOT NULL AND p_worker_id = public.current_employee_id() THEN
    -- 社員につながった閲覧などの担当者は、自分の休みだけ入れられる（前の事前の申請 request_paid_leave と同じく、社員なら役割を問わない）
    SELECT w.id, NULLIF(btrim(w.name), '') INTO v_worker_id, v_worker FROM "Workers" w WHERE w.id = p_worker_id;
  ELSE
    RAISE EXCEPTION '休みを登録する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF v_worker_id IS NULL OR v_worker IS NULL OR p_date IS NULL OR jsonb_typeof(v_entries) <> 'array' THEN
    RAISE EXCEPTION '休みの登録内容が不正です。' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_declared_worker(v_worker_id, v_worker) THEN
    RAISE EXCEPTION '作業員の ID と名前が一致しません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = v_worker_id AND w.subcontractor_id IS NULL) THEN
    RAISE EXCEPTION '作業員が見つかりません。' USING ERRCODE = '22023';
  END IF;

  -- 作業員本人が選べる日は、過去 60 日から 1 年先まで（G9。代理入力の担当者・事務所は制限しない）
  IF NOT v_office AND (p_date < v_today - 60 OR p_date > v_today + 365) THEN
    RAISE EXCEPTION '休みの画面から入れられるのは % から % までの日です。それ以外の日は事務所に連絡してください。',
      v_today - 60, v_today + 365 USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));
  -- 有給の申請に付ける理由（同期トリガーが読む。この取引の中だけ）
  PERFORM set_config('app.paid_leave_reason', COALESCE(btrim(p_reason), ''), true);

  FOR v_entry IN SELECT * FROM jsonb_array_elements(v_entries) LOOP
    v_title := v_entry->>'title';
    v_part := public._leave_part(v_title);
    IF v_part IS NULL THEN
      RAISE EXCEPTION '休みの種別が不正です（%）。', COALESCE(v_title, '空') USING ERRCODE = '22023';
    END IF;
    IF v_part = ANY(v_parts) OR (v_part = 'full' AND cardinality(v_parts) > 0) OR 'full' = ANY(v_parts) THEN
      RAISE EXCEPTION '1日の休みは「終日」1つか、「午前」「午後」それぞれ1つまでです。' USING ERRCODE = '22023';
    END IF;
    v_parts := v_parts || v_part;
  END LOOP;

  -- 残す行: 種別と振替元が入力と同じ行（それぞれ 1 行まで）
  FOR v_entry IN SELECT * FROM jsonb_array_elements(v_entries) LOOP
    v_title := v_entry->>'title';
    v_sub := NULLIF(v_entry->>'substitute_for_date', '')::date;
    SELECT a.id INTO v_kept FROM "Assignments" a
     WHERE a."workerId" = v_worker_id AND a.date = p_date AND a."projectId" IS NULL
       AND a.title = v_title AND a.substitute_for_date IS NOT DISTINCT FROM v_sub
       AND NOT (a.id = ANY (v_keep))
     ORDER BY a.id LIMIT 1;
    IF v_kept IS NOT NULL THEN
      v_keep := v_keep || v_kept;
    END IF;
  END LOOP;

  -- 残さない有給・振休を消す（振替元の使用量は、消したあとの行で数える）
  DELETE FROM "Assignments" a
   WHERE a."workerId" = v_worker_id AND a.date = p_date
     AND a."projectId" IS NULL AND public._leave_weight(a.title) IS NOT NULL
     AND NOT (a.id = ANY (v_keep));

  FOR v_entry IN SELECT * FROM jsonb_array_elements(v_entries) LOOP
    v_title := v_entry->>'title';
    v_sub := NULLIF(v_entry->>'substitute_for_date', '')::date;

    -- 残した行と同じ内容なら入れ直さない
    IF EXISTS (SELECT 1 FROM "Assignments" a
                WHERE a.id = ANY (v_keep) AND a.title = v_title AND a.substitute_for_date IS NOT DISTINCT FROM v_sub) THEN
      CONTINUE;
    END IF;

    IF v_title LIKE '振休%' THEN
      IF v_sub IS NULL THEN
        RAISE EXCEPTION '振休は振替元（休日に出勤した日）を選んでください。' USING ERRCODE = '22023';
      END IF;
      IF v_sub = p_date THEN
        RAISE EXCEPTION '振替元に休みを取る日と同じ日は選べません。' USING ERRCODE = '22023';
      END IF;
      IF NOT public._is_non_working_day(v_sub) THEN
        RAISE EXCEPTION '振替元（%）は休業日ではありません。', v_sub USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM "TaskRecords" tr WHERE tr.worker_name = v_worker AND tr.date = v_sub) THEN
        RAISE EXCEPTION '振替元（%）に日報がありません。', v_sub USING ERRCODE = '22023';
      END IF;

      SELECT COALESCE(sum(public._leave_weight(a.title)), 0) INTO v_used
        FROM "Assignments" a
       WHERE a."workerId" = v_worker_id AND a.substitute_for_date = v_sub;
      v_new := public._leave_weight(v_title);
      IF v_used + v_new > 1.0 THEN
        RAISE EXCEPTION '振替元（%）は使える日数を超えています（1日分まで）。', v_sub USING ERRCODE = '22023';
      END IF;
    ELSE
      v_sub := NULL;
      -- 今日以後の有給は、使える残り（承認待ちを引いた分）が足りなければ入れられない（G2a）。
      -- 過去の日は休んだ事実を残すため止めず、承認者に知らせる（同期トリガーが残り不足の印を付ける）
      IF p_date >= v_today AND (v_start IS NULL OR p_date >= v_start) THEN
        v_available := public._paid_leave_available(v_worker_id, p_date);
        IF v_available < public._leave_weight(v_title) THEN
          RAISE EXCEPTION '有給の残りが足りません（% の使える残り % 日）。', p_date, v_available USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;

    SELECT COALESCE(max(a.assignment_order), 0) + 1 INTO v_order
      FROM "Assignments" a
     WHERE a."workerId" = v_worker_id AND a.date = p_date;

    INSERT INTO "Assignments" (date, "workerId", "projectId", "projectTaskId", title, assignment_order, substitute_for_date)
    VALUES (p_date, v_worker_id, NULL, NULL, v_title, v_order, v_sub);
  END LOOP;

  PERFORM set_config('app.paid_leave_reason', '', true);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', a.id, 'title', a.title, 'substitute_for_date', a.substitute_for_date,
           'assignment_order', a.assignment_order
         ) ORDER BY a.assignment_order), '[]'::jsonb)
    INTO v_result
    FROM "Assignments" a
   WHERE a."workerId" = v_worker_id AND a.date = p_date
     AND a."projectId" IS NULL AND public._leave_weight(a.title) IS NOT NULL;
  RETURN v_result;
END;
$$;


REVOKE EXECUTE ON FUNCTION public.save_worker_day_leave(bigint, text, date, jsonb, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_worker_day_leave(bigint, text, date, jsonb, text) TO authenticated;

-- ---------- 4. 承認待ちの一覧に入れた人の名前 ----------
DROP FUNCTION IF EXISTS public.get_paid_leave_approval_queue();

CREATE OR REPLACE FUNCTION public.get_paid_leave_approval_queue()
RETURNS TABLE (
  request_id bigint, worker_id bigint, worker_name text, leave_date date, part text, days numeric,
  source text, step integer, step_count integer, insufficient_balance boolean, reason text,
  available_days numeric, created_at timestamptz, proxy boolean, requested_by_name text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me bigint := public.current_employee_id();
  v_office boolean := public.is_office_or_admin();
BEGIN
  IF v_me IS NULL AND NOT v_office THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r.id, r.worker_id, w.name, r.leave_date, r.part, r.days, r.source, r.current_step,
         (SELECT count(*)::integer FROM paid_leave_request_steps s2 WHERE s2.request_id = r.id),
         r.insufficient_balance, r.reason,
         public._paid_leave_available(r.worker_id, r.leave_date, r.id),
         r.created_at,
         NOT COALESCE(s.approver_worker_id = v_me AND NOT public.is_resigned(a.resignation_date::text), false),
         r.requested_by_name
    FROM paid_leave_requests r
    JOIN paid_leave_request_steps s ON s.request_id = r.id AND s.step = r.current_step
    JOIN "Workers" w ON w.id = r.worker_id
    LEFT JOIN "Workers" a ON a.id = s.approver_worker_id
   WHERE r.status = 'pending'
     AND r.worker_id IS DISTINCT FROM v_me
     AND (
       (s.approver_worker_id = v_me AND NOT public.is_resigned(a.resignation_date::text))
       OR (v_office AND (s.approver_worker_id IS NULL OR public.is_resigned(a.resignation_date::text)))
     )
   ORDER BY r.leave_date, r.id;
END;
$$;


REVOKE EXECUTE ON FUNCTION public.get_paid_leave_approval_queue() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_approval_queue() TO authenticated;
