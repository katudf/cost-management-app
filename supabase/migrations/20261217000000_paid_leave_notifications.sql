-- =========================================================
-- 有給管理 第 3 段階: LINE WORKS の通知（設計: docs/specs/paid-leave.md §3.11、§10）
--
-- 1. notification_outbox の kind に有給の 6 種類を足す
-- 2. 申請の流れが進んだときに outbox に積む
--    - 承認待ちになった（申請した・前の段が承認した）→ その段の承認者（承認者なし・退職なら事務・管理者）
--    - 承認された（最後の段）・却下された → 本人
--    - 承認後に本人が取り消した → 承認した人たち。事務・管理者が取り消した → 本人
--    - 承認待ちのまま取り下げられた → 承認待ちの通知を受けた段の承認者（いなければ事務・管理者）
--    配置表の「元に戻す」で元の状態に戻ったとき（ended_by_removal が外れた）は、取り消し・取り下げを知らせた相手にだけ、
--    戻ったことを知らせる（取り消し → 「元に戻しました」、取り下げ → もう一度承認待ちの通知）
-- 3. 取得日の前日に承認待ちの申請を催促する（pg_cron、毎日 9:00 日本時間）
--
-- ON/OFF は lineworks_enabled と、承認待ち・催促は lineworks_notify_approval_pending、
-- 結果・取り消しは lineworks_notify_approval_result に従う。通知に失敗しても申請の保存は止めない。
-- 前提: 20261202010000_lineworks_approval_notifications.sql、20261215010000_paid_leave_requests.sql
-- =========================================================

ALTER TABLE public.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check;
ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_outbox_kind_check CHECK (kind IN (
  'overtime_pending', 'allowance_pending',
  'overtime_approved', 'allowance_approved',
  'estimate_pending', 'estimate_approved', 'estimate_returned',
  'cert_expiry',
  'paid_leave_pending', 'paid_leave_approved', 'paid_leave_rejected', 'paid_leave_cancelled', 'paid_leave_reminder',
  'paid_leave_withdrawn'));

-- ---------------------------------------------------------
-- 本文の部品
-- ---------------------------------------------------------
-- 「12/19（金）終日」
CREATE OR REPLACE FUNCTION public._paid_leave_when(p_date date, p_part text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT to_char(p_date, 'FMMM/FMDD') || '（' || (ARRAY['日','月','火','水','木','金','土'])[extract(dow FROM p_date)::int + 1] || '）'
    || CASE p_part WHEN 'full' THEN '終日' WHEN 'am' THEN '午前' WHEN 'pm' THEN '午後' ELSE '' END;
$$;

-- ---------------------------------------------------------
-- 宛先
-- ---------------------------------------------------------
-- 社員宛てに積む。社員に LINE WORKS の ID が無く、同じログインの担当者に ID があれば担当者宛てにする（§3.11）。
-- どちらにも無ければ社員宛てに積み、送れなかった通知（宛先なし）として設定画面に出す
CREATE OR REPLACE FUNCTION public._enqueue_paid_leave_to_worker(
  p_kind text, p_request_id bigint, p_worker_id bigint, p_message text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_id bigint;
BEGIN
  IF p_worker_id IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = p_worker_id
                  AND nullif(btrim(coalesce(w.lineworks_user_id, '')), '') IS NOT NULL) THEN
    SELECT st.id INTO v_staff_id
      FROM office_staff st JOIN "Workers" w ON w.auth_user_id = st.auth_user_id
     WHERE w.id = p_worker_id AND st.auth_user_id IS NOT NULL
       AND nullif(btrim(coalesce(st.lineworks_user_id, '')), '') IS NOT NULL
     ORDER BY st.id LIMIT 1;
  END IF;
  IF v_staff_id IS NOT NULL THEN
    PERFORM public._enqueue_notification(p_kind, 'paid_leave_requests', p_request_id, 'staff', v_staff_id, p_message);
  ELSE
    PERFORM public._enqueue_notification(p_kind, 'paid_leave_requests', p_request_id, 'worker', p_worker_id, p_message);
  END IF;
END;
$$;

-- 事務・管理者宛てに積む（資格の期限の通知と同じく、LINE WORKS の ID が分かる担当者だけ）。p_except_worker の人は除く
CREATE OR REPLACE FUNCTION public._enqueue_paid_leave_to_office(
  p_kind text, p_request_id bigint, p_message text, p_except_worker bigint DEFAULT NULL)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message)
  SELECT p_kind, 'paid_leave_requests', p_request_id, 'staff', st.id, left(p_message, 800)
    FROM public.office_staff st
   WHERE st.role IN ('admin', 'office')
     AND NOT EXISTS (SELECT 1 FROM public."Workers" me
                      WHERE me.id = p_except_worker AND st.auth_user_id IS NOT NULL AND me.auth_user_id = st.auth_user_id)
     AND (nullif(btrim(coalesce(st.lineworks_user_id, '')), '') IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM public."Workers" lw
             WHERE st.auth_user_id IS NOT NULL
               AND lw.auth_user_id = st.auth_user_id
               AND lw.resignation_date IS NULL
               AND nullif(btrim(coalesce(lw.lineworks_user_id, '')), '') IS NOT NULL))
   ORDER BY st.id;
$$;

-- 今の段の承認者（承認者なし・退職なら NULL = 事務・管理者が代わりに決める）
CREATE OR REPLACE FUNCTION public._paid_leave_current_approver(p_request_id bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.approver_worker_id
    FROM public.paid_leave_requests r
    JOIN public.paid_leave_request_steps s ON s.request_id = r.id AND s.step = r.current_step
    JOIN public."Workers" w ON w.id = s.approver_worker_id
   WHERE r.id = p_request_id AND r.status = 'pending'
     AND NOT public.is_resigned(w.resignation_date::text);
$$;

-- 承認待ちの通知を積む（承認者へ。いなければ事務・管理者へ）
CREATE OR REPLACE FUNCTION public._notify_paid_leave_pending(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  r public.paid_leave_requests;
  v_name text;
  v_total integer;
  v_approver bigint;
  v_body text;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN;
  END IF;
  SELECT * INTO r FROM public.paid_leave_requests WHERE id = p_request_id;
  IF NOT FOUND OR r.status <> 'pending' THEN
    RETURN;
  END IF;
  SELECT btrim(name) INTO v_name FROM public."Workers" WHERE id = r.worker_id;
  SELECT count(*) INTO v_total FROM public.paid_leave_request_steps WHERE request_id = r.id;
  v_approver := public._paid_leave_current_approver(r.id);

  v_body := E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_when(r.leave_date, r.part)
    || E'\n' || CASE r.source WHEN 'advance' THEN '事前の申請' WHEN 'daily_report' THEN '日報から' ELSE '配置表から（代理）' END
    || CASE WHEN v_total > 1 THEN '・' || r.current_step || '/' || v_total || ' 段目' ELSE '' END
    || CASE WHEN nullif(btrim(coalesce(r.reason, '')), '') IS NOT NULL THEN E'\n理由: ' || left(btrim(r.reason), 200) ELSE '' END
    || CASE WHEN r.insufficient_balance THEN E'\n※ 残日数が足りません' ELSE '' END;

  IF v_approver IS NOT NULL THEN
    PERFORM public._enqueue_paid_leave_to_worker('paid_leave_pending', r.id, v_approver,
      '【有給の承認待ち】' || v_body || E'\n「有給」の画面から承認してください。');
  ELSE
    PERFORM public._enqueue_paid_leave_to_office('paid_leave_pending', r.id,
      '【有給の承認待ち（承認者なし）】' || v_body
        || E'\n管理者画面の「従業員」→「有給」→「申請」から決めてください。', r.worker_id);
  END IF;
END;
$$;

-- ---------------------------------------------------------
-- トリガー
-- ---------------------------------------------------------
-- 申請したとき: step 1 が入ったとき。承認の流れは 1 段ずつ入るので、そろってから（トランザクションの終わりに）積む
CREATE OR REPLACE FUNCTION public._paid_leave_steps_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.step = 1 THEN
    BEGIN
      PERFORM public._notify_paid_leave_pending(NEW.request_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
    END;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_paid_leave_steps_notify ON public.paid_leave_request_steps;
CREATE CONSTRAINT TRIGGER trg_paid_leave_steps_notify
  AFTER INSERT ON public.paid_leave_request_steps
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public._paid_leave_steps_notify();

-- 申請の状態・段が変わったとき
CREATE OR REPLACE FUNCTION public._paid_leave_requests_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  v_name text;
  v_when text;
  v_comment text;
  v_applicant_uid uuid;
  v_approver record;
  v_recipient record;
  v_step_approver bigint;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT btrim(name), auth_user_id INTO v_name, v_applicant_uid FROM public."Workers" WHERE id = NEW.worker_id;
    v_when := public._paid_leave_when(NEW.leave_date, NEW.part);

    -- 配置表の「元に戻す」で元の状態に戻った: 取り消し・取り下げを知らせた相手にだけ、戻ったことを知らせる
    IF OLD.ended_by_removal AND NOT NEW.ended_by_removal THEN
      IF OLD.status = 'cancelled' AND NEW.status = 'approved' THEN
        FOR v_recipient IN
          SELECT DISTINCT o.recipient_type, o.recipient_id FROM public.notification_outbox o
           WHERE o.kind = 'paid_leave_cancelled' AND o.source_table = 'paid_leave_requests' AND o.source_id = NEW.id
           ORDER BY o.recipient_type, o.recipient_id
        LOOP
          PERFORM public._enqueue_notification('paid_leave_approved', 'paid_leave_requests', NEW.id,
            v_recipient.recipient_type, v_recipient.recipient_id,
            '【有給の取り消しを元に戻しました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
              || E'\n配置表に戻り、承認済みのままです。');
        END LOOP;
      ELSIF OLD.status = 'withdrawn' AND NEW.status = 'pending'
            AND EXISTS (SELECT 1 FROM public.notification_outbox o
                         WHERE o.kind = 'paid_leave_withdrawn' AND o.source_table = 'paid_leave_requests' AND o.source_id = NEW.id) THEN
        PERFORM public._notify_paid_leave_pending(NEW.id);
      END IF;

    -- 次の段の承認待ちになった
    ELSIF NEW.status = 'pending' AND OLD.status = 'pending' AND NEW.current_step IS DISTINCT FROM OLD.current_step THEN
      PERFORM public._notify_paid_leave_pending(NEW.id);

    -- 承認された（最後の段）
    ELSIF NEW.status = 'approved' AND OLD.status = 'pending' AND s.lineworks_notify_approval_result THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_approved', NEW.id, NEW.worker_id,
        '【有給が承認されました】' || E'\n' || v_when || E'\n配置表に入りました。');

    -- 却下された
    ELSIF NEW.status = 'rejected' AND OLD.status = 'pending' AND s.lineworks_notify_approval_result THEN
      SELECT nullif(btrim(st.comment), '') INTO v_comment FROM public.paid_leave_request_steps st
       WHERE st.request_id = NEW.id AND st.decision = 'rejected' ORDER BY st.step DESC LIMIT 1;
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_rejected', NEW.id, NEW.worker_id,
        '【有給が却下されました】' || E'\n' || v_when
          || CASE WHEN v_comment IS NOT NULL THEN E'\n理由: ' || left(v_comment, 200) ELSE '' END);

    -- 承認後に取り消された
    ELSIF NEW.status = 'cancelled' AND OLD.status = 'approved' AND s.lineworks_notify_approval_result THEN
      IF NEW.cancelled_by IS NOT NULL AND NEW.cancelled_by = v_applicant_uid THEN
        -- 本人が取り消した → 承認した人たち
        FOR v_approver IN
          SELECT DISTINCT st.decided_by_worker_id AS id FROM public.paid_leave_request_steps st
           WHERE st.request_id = NEW.id AND st.decision = 'approved'
             AND st.decided_by_worker_id IS NOT NULL AND st.decided_by_worker_id <> NEW.worker_id
        LOOP
          PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', NEW.id, v_approver.id,
            '【承認した有給が取り消されました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
              || CASE WHEN nullif(btrim(coalesce(NEW.cancel_reason, '')), '') IS NOT NULL
                      THEN E'\n理由: ' || left(btrim(NEW.cancel_reason), 200) ELSE '' END);
        END LOOP;
      ELSE
        -- 事務・管理者が取り消した → 本人
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', NEW.id, NEW.worker_id,
          '【有給が取り消されました】' || E'\n' || v_when
            || CASE WHEN nullif(btrim(coalesce(NEW.cancel_reason, '')), '') IS NOT NULL
                    THEN E'\n理由: ' || left(btrim(NEW.cancel_reason), 200) ELSE '' END
            || E'\n配置表からも消えました。');
      END IF;

    -- 承認待ちのまま取り下げられた（本人・配置表で消した・別の時間帯を入れた）。承認待ちを知らせていたときだけ
    ELSIF NEW.status = 'withdrawn' AND OLD.status = 'pending' AND s.lineworks_notify_approval_pending
          AND EXISTS (SELECT 1 FROM public.notification_outbox o
                       WHERE o.kind = 'paid_leave_pending' AND o.source_table = 'paid_leave_requests' AND o.source_id = NEW.id) THEN
      SELECT st.approver_worker_id INTO v_step_approver
        FROM public.paid_leave_request_steps st JOIN public."Workers" w ON w.id = st.approver_worker_id
       WHERE st.request_id = NEW.id AND st.step = OLD.current_step
         AND NOT public.is_resigned(w.resignation_date::text);
      v_comment := '【有給の申請が取り下げられました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
        || CASE WHEN nullif(btrim(coalesce(NEW.cancel_reason, '')), '') IS NOT NULL
                THEN E'\n理由: ' || left(btrim(NEW.cancel_reason), 200) ELSE '' END
        || E'\n承認は要りません。';
      IF v_step_approver IS NOT NULL THEN
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_withdrawn', NEW.id, v_step_approver, v_comment);
      ELSE
        PERFORM public._enqueue_paid_leave_to_office('paid_leave_withdrawn', NEW.id, v_comment, NEW.worker_id);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_paid_leave_requests_notify ON public.paid_leave_requests;
CREATE TRIGGER trg_paid_leave_requests_notify
  AFTER UPDATE OF status, current_step ON public.paid_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._paid_leave_requests_notify();

-- ---------------------------------------------------------
-- 取得日の前日の催促（L16）
-- ---------------------------------------------------------
-- 明日（p_today + 1）の承認待ちを、今の段の承認者と事務・管理者へ。同じ申請には 1 回だけ。戻り値: 積んだ申請の数
CREATE OR REPLACE FUNCTION public._enqueue_paid_leave_reminders(
  p_today date DEFAULT (now() AT TIME ZONE 'Asia/Tokyo')::date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  r record;
  v_approver bigint;
  v_message text;
  v_count integer := 0;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT q.id, q.worker_id, q.leave_date, q.part, btrim(w.name) AS name
      FROM public.paid_leave_requests q JOIN public."Workers" w ON w.id = q.worker_id
     WHERE q.status = 'pending' AND q.leave_date = p_today + 1
       AND NOT EXISTS (SELECT 1 FROM public.notification_outbox o
                        WHERE o.kind = 'paid_leave_reminder' AND o.source_table = 'paid_leave_requests' AND o.source_id = q.id)
     ORDER BY q.id
  LOOP
    v_approver := public._paid_leave_current_approver(r.id);
    v_message := '【明日の有給がまだ承認待ちです】' || E'\n' || coalesce(r.name, '') || ' ' || public._paid_leave_when(r.leave_date, r.part);
    IF v_approver IS NOT NULL THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_reminder', r.id, v_approver,
        v_message || E'\n「有給」の画面から承認してください。');
    END IF;
    PERFORM public._enqueue_paid_leave_to_office('paid_leave_reminder', r.id,
      v_message || CASE WHEN v_approver IS NULL THEN E'\n承認者がいないため、管理者画面の「従業員」→「有給」→「申請」から決めてください。'
                        ELSE E'\n承認者に確認してください。' END,
      r.worker_id);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_when(date, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._enqueue_paid_leave_to_worker(text, bigint, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._enqueue_paid_leave_to_office(text, bigint, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._paid_leave_current_approver(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._notify_paid_leave_pending(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._paid_leave_steps_notify() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._paid_leave_requests_notify() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._enqueue_paid_leave_reminders(date) FROM PUBLIC, anon, authenticated;

-- 毎日 0:00 UTC（日本時間 9:00）
SELECT cron.unschedule('paid-leave-reminder') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'paid-leave-reminder');
SELECT cron.schedule('paid-leave-reminder', '0 0 * * *',
  $cron$ SELECT public._enqueue_paid_leave_reminders(); $cron$);
