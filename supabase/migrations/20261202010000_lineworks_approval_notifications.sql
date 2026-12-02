-- 承認の LINE WORKS 通知（設計: docs/specs/lineworks-approval-notifications.md）
--
-- 残業・作業手当・見積の承認に関わる出来事を DB のトリガーで拾い、notification_outbox に積む。
-- 積んだ行は Edge Function lineworks-dispatch が LINE WORKS の Bot から個人宛てに送る。
-- Edge Function は pg_net で呼ぶ（outbox に積んだとき＋5 分おきの送り直し）。
--
-- トリガーが失敗しても、元の保存（日報・承認・見積）は止めない（WARNING を出すだけ）。

CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- ---------------------------------------------------------
-- 設定
-- ---------------------------------------------------------
-- 担当者（事務・管理者）の LINE WORKS ID。空なら、紐づく作業員（Workers.auth_user_id が同じ）の ID を使う（Q1）
ALTER TABLE public.office_staff
  ADD COLUMN IF NOT EXISTS lineworks_user_id text;

-- 通知の種類ごとの ON/OFF（Q8）と、本文に入れるアプリの URL（Q9）。全体の ON/OFF は lineworks_enabled
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS lineworks_notify_approval_pending boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS lineworks_notify_approval_result  boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS lineworks_notify_estimate_request boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS lineworks_notify_estimate_result  boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS lineworks_worker_app_url text,
  ADD COLUMN IF NOT EXISTS lineworks_admin_app_url  text;

-- ---------------------------------------------------------
-- 送信待ちの表
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_outbox (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind            text   NOT NULL CHECK (kind IN (
                    'overtime_pending', 'allowance_pending',
                    'overtime_approved', 'allowance_approved',
                    'estimate_pending', 'estimate_approved', 'estimate_returned')),
  source_table    text   NOT NULL,
  source_id       bigint NOT NULL,
  recipient_type  text   NOT NULL CHECK (recipient_type IN ('worker', 'staff')),
  recipient_id    bigint NOT NULL,
  message         text   NOT NULL,
  status          text   NOT NULL DEFAULT 'pending' CHECK (status IN (
                    'pending', 'sending', 'sent', 'failed', 'no_recipient', 'disabled')),
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  last_attempt_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_status
  ON public.notification_outbox (status, id);
CREATE INDEX IF NOT EXISTS idx_notification_outbox_created_at
  ON public.notification_outbox (created_at);

-- 読めるのは事務・管理者（設定画面の送信失敗の表示）。書くのはトリガー（SECURITY DEFINER）と Edge Function（service role）だけ
ALTER TABLE public.notification_outbox ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "notification_outbox_select_office" ON public.notification_outbox;
CREATE POLICY "notification_outbox_select_office" ON public.notification_outbox
  FOR SELECT TO authenticated
  USING (public.is_office_or_admin());
REVOKE ALL ON public.notification_outbox FROM anon, authenticated;
GRANT SELECT ON public.notification_outbox TO authenticated;

-- ---------------------------------------------------------
-- Edge Function lineworks-dispatch を呼ぶときの合言葉
-- ---------------------------------------------------------
-- lineworks-dispatch はログインを確かめない（verify_jwt = false）。DB から呼ぶときにこの値をヘッダ x-dispatch-token に付け、
-- 関数は service role でこの表を読んで同じかを確かめる。合わない呼び出しは outbox に触らずに断る。
-- 値はマイグレーションで作るので、Secrets や Vault に手で入れる必要はない。画面（anon / authenticated）からは読めない
CREATE TABLE IF NOT EXISTS public.lineworks_dispatch_token (
  id    integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  token text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
);
INSERT INTO public.lineworks_dispatch_token (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.lineworks_dispatch_token ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lineworks_dispatch_token FROM anon, authenticated;

-- ---------------------------------------------------------
-- 小さな関数
-- ---------------------------------------------------------
-- 送り先の Edge Function。本番プロジェクトは 1 つだけなので固定にする
-- （管理者が書き換えられる system_settings には置かない。任意の URL を DB から叩かせないため）
CREATE OR REPLACE FUNCTION public._lineworks_dispatch_url()
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'https://quaollobtalcixmlpmps.supabase.co/functions/v1/lineworks-dispatch'::text;
$$;

-- 時間の表示（2 → 2.0）
CREATE OR REPLACE FUNCTION public._fmt_hours(p numeric)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT to_char(coalesce(p, 0), 'FM9990.0');
$$;

-- 現場の表示名（略称があれば略称）
CREATE OR REPLACE FUNCTION public._project_label(p_project_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(nullif(btrim(short_name), ''), nullif(btrim(name), ''), '現場')
    FROM public."Projects" WHERE id = p_project_id;
$$;

-- 作業員名 → 在籍中の作業員 ID（同名が複数いれば一番小さい ID）
CREATE OR REPLACE FUNCTION public._active_worker_id_by_name(p_name text)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id FROM public."Workers"
   WHERE btrim(name) = btrim(p_name) AND resignation_date IS NULL
   ORDER BY id LIMIT 1;
$$;

-- outbox に 1 行積む
CREATE OR REPLACE FUNCTION public._enqueue_notification(
  p_kind text, p_source_table text, p_source_id bigint,
  p_recipient_type text, p_recipient_id bigint, p_message text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message)
  VALUES (p_kind, p_source_table, p_source_id, p_recipient_type, p_recipient_id, left(p_message, 800));
$$;

-- ---------------------------------------------------------
-- 残業・作業手当
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._notify_work_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  v_is_overtime boolean := TG_TABLE_NAME = 'OvertimeApprovals';
  v_foreman_id bigint;
  v_manager1_id bigint;
  v_approver_id bigint;
  v_approver_name text;
  v_applicant_id bigint;
  v_detail text;
  v_reason text;
  v_head text;
  v_early numeric;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled THEN
    RETURN NULL;
  END IF;

  -- 本文の中身（現場・日付・人・時間/作業）
  v_head := public._project_label(NEW.project_id) || ' ' || to_char(NEW.date, 'FMMM/FMDD') || ' ' || btrim(NEW.worker_name);
  -- 2 つの表で列が違う。plpgsql は式ごとに NEW の列を解決するので、片方にしかない列は IF の中でだけ読む
  IF v_is_overtime THEN
    -- requested_hours は承認が要る時間外の合計で、条件外の早出も含む（20261130000000 の _late_overtime_total）。
    -- 早出の内訳（requested_early_hours）は、日報の保存で申請を作った「あと」に別の UPDATE で入る
    -- （_sync_overtime_approval_from_records）。承認待ちになった時点ではまだ古いので、日報から数え直す
    IF NEW.status = 'pending' THEN
      v_early := LEAST(coalesce(public._unapproved_early_total(NEW.project_id, NEW.worker_name, NEW.date), 0),
                       coalesce(NEW.requested_hours, 0));
    ELSE
      v_early := coalesce(NEW.requested_early_hours, 0);
    END IF;
    v_detail := '時間外 ' || public._fmt_hours(NEW.requested_hours) || ' 時間'
      || CASE WHEN v_early > 0 THEN '（うち早出 ' || public._fmt_hours(v_early) || ' 時間）' ELSE '' END;
    v_reason := nullif(btrim(coalesce(NEW.reason, '')), '');
  ELSE
    v_detail := '作業手当（' || coalesce(nullif(array_to_string(
      CASE WHEN NEW.status = 'approved' THEN coalesce(NEW.approved_task_names, NEW.task_names) ELSE NEW.task_names END,
      '・'), ''), '対象作業') || '）';
  END IF;

  -- 承認待ちになった（作られた、または承認済み等から戻った）→ 承認する人へ（Q3。承認待ちのまま直したときは送らない: Q4）
  IF NEW.status = 'pending'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'pending')
     AND s.lineworks_notify_approval_pending THEN

    SELECT foreman_worker_id, site_manager_1_worker_id
      INTO v_foreman_id, v_manager1_id
      FROM public."Projects" WHERE id = NEW.project_id;

    -- 承認の振り分けは docs/specs/site-manager-overtime-approval.md §1.2 と同じ
    IF v_is_overtime AND v_manager1_id IS NOT NULL
       AND public.is_site_manager_member(NEW.project_id, NEW.worker_name) THEN
      v_approver_id := v_manager1_id;
    ELSE
      v_approver_id := v_foreman_id;
    END IF;

    -- 承認する人がいない（Q6）、または本人が承認する人（Q5）なら送らない
    IF v_approver_id IS NOT NULL THEN
      SELECT name INTO v_approver_name FROM public."Workers" WHERE id = v_approver_id;
      IF btrim(coalesce(v_approver_name, '')) <> btrim(NEW.worker_name) THEN
        PERFORM public._enqueue_notification(
          CASE WHEN v_is_overtime THEN 'overtime_pending' ELSE 'allowance_pending' END,
          TG_TABLE_NAME, NEW.id, 'worker', v_approver_id,
          CASE WHEN v_is_overtime THEN '【残業の承認待ち】' ELSE '【作業手当の承認待ち】' END
            || E'\n' || v_head || E'\n' || v_detail
            || CASE WHEN v_reason IS NOT NULL THEN E'\n理由: ' || left(v_reason, 200) ELSE '' END
            || E'\n作業員画面から承認してください。');
      END IF;
    END IF;
  END IF;

  -- 承認済みになった → 申請した作業員へ。自分で承認したとき（approve_* が確認済みにする）は送らない（Q5）
  IF TG_OP = 'UPDATE'
     AND NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved'
     AND NEW.acknowledged_at IS NULL
     AND btrim(coalesce(NEW.approved_by, '')) <> btrim(NEW.worker_name)
     AND s.lineworks_notify_approval_result THEN

    v_applicant_id := public._active_worker_id_by_name(NEW.worker_name);
    IF v_applicant_id IS NOT NULL THEN
      PERFORM public._enqueue_notification(
        CASE WHEN v_is_overtime THEN 'overtime_approved' ELSE 'allowance_approved' END,
        TG_TABLE_NAME, NEW.id, 'worker', v_applicant_id,
        CASE WHEN v_is_overtime THEN '【残業が承認されました】' ELSE '【作業手当が承認されました】' END
          || E'\n' || v_head || E'\n' || v_detail
          || CASE WHEN nullif(btrim(coalesce(NEW.approved_by, '')), '') IS NOT NULL
                  THEN E'\n承認: ' || btrim(NEW.approved_by) ELSE '' END);
    END IF;
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'LINE WORKS 通知の作成に失敗しました (%: %): %', TG_TABLE_NAME, NEW.id, SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_overtime_approval ON public."OvertimeApprovals";
CREATE TRIGGER trg_notify_overtime_approval
  AFTER INSERT OR UPDATE OF status ON public."OvertimeApprovals"
  FOR EACH ROW EXECUTE FUNCTION public._notify_work_approval();

DROP TRIGGER IF EXISTS trg_notify_work_allowance_approval ON public."WorkAllowanceApprovals";
CREATE TRIGGER trg_notify_work_allowance_approval
  AFTER INSERT OR UPDATE OF status ON public."WorkAllowanceApprovals"
  FOR EACH ROW EXECUTE FUNCTION public._notify_work_approval();

-- ---------------------------------------------------------
-- 見積
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._notify_estimate_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  v_head text;
  v_customer text;
  v_requester text;
  v_approver text;
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;
  IF NEW.status NOT IN ('pending', 'approved', 'returned') THEN
    RETURN NULL;
  END IF;

  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled THEN
    RETURN NULL;
  END IF;

  -- 依頼者と承認者が同じ人なら送らない
  IF NEW.staff_id IS NOT DISTINCT FROM NEW.approver_staff_id THEN
    RETURN NULL;
  END IF;

  SELECT name INTO v_customer FROM public."Customers" WHERE id = NEW.customer_id;
  SELECT name INTO v_requester FROM public.office_staff WHERE id = NEW.staff_id;
  SELECT name INTO v_approver FROM public.office_staff WHERE id = NEW.approver_staff_id;

  -- 金額はトークに残るので入れない
  v_head := '見積 No.' || NEW.estimate_number
    || CASE WHEN nullif(btrim(coalesce(v_customer, '')), '') IS NOT NULL THEN E'\n' || btrim(v_customer) || ' 様' ELSE '' END
    || CASE WHEN nullif(btrim(coalesce(NEW.title, '')), '') IS NOT NULL THEN E'\n' || left(btrim(NEW.title), 100) ELSE '' END;

  IF NEW.status = 'pending' THEN
    IF NEW.approver_staff_id IS NOT NULL AND s.lineworks_notify_estimate_request THEN
      PERFORM public._enqueue_notification(
        'estimate_pending', 'estimates', NEW.id, 'staff', NEW.approver_staff_id,
        '【見積の承認依頼】' || E'\n' || v_head
          || CASE WHEN v_requester IS NOT NULL THEN E'\n依頼: ' || v_requester ELSE '' END
          || E'\n管理者画面の見積一覧から確認してください。');
    END IF;
  ELSIF NEW.staff_id IS NOT NULL AND s.lineworks_notify_estimate_result THEN
    PERFORM public._enqueue_notification(
      CASE WHEN NEW.status = 'approved' THEN 'estimate_approved' ELSE 'estimate_returned' END,
      'estimates', NEW.id, 'staff', NEW.staff_id,
      CASE WHEN NEW.status = 'approved' THEN '【見積が承認されました】' ELSE '【見積が差し戻されました】' END
        || E'\n' || v_head
        || CASE WHEN v_approver IS NOT NULL THEN E'\n承認者: ' || v_approver ELSE '' END
        || CASE WHEN NEW.status = 'returned' AND nullif(btrim(coalesce(NEW.returned_reason, '')), '') IS NOT NULL
                THEN E'\n理由: ' || left(btrim(NEW.returned_reason), 300) ELSE '' END);
  END IF;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'LINE WORKS 通知の作成に失敗しました (estimates: %): %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_estimate_status ON public.estimates;
CREATE TRIGGER trg_notify_estimate_status
  AFTER INSERT OR UPDATE OF status ON public.estimates
  FOR EACH ROW EXECUTE FUNCTION public._notify_estimate_status();

-- ---------------------------------------------------------
-- Edge Function を呼ぶ
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._kick_lineworks_dispatch()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM net.http_post(
    url := public._lineworks_dispatch_url(),
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dispatch-token', (SELECT token FROM public.lineworks_dispatch_token WHERE id = 1)),
    timeout_milliseconds := 30000
  );
EXCEPTION WHEN OTHERS THEN
  -- 呼べなくても 5 分おきの送り直しで拾うので、元の保存は止めない
  RAISE WARNING 'lineworks-dispatch を呼べませんでした: %', SQLERRM;
END;
$$;

-- outbox に積んだら呼ぶ。1 つのトランザクション（日報の保存など）で何行積んでも 1 回だけ呼ぶ。
-- pg_net はコミット後に送るので、Edge Function からは積んだ行がすべて見える（宛先ごとに 1 通にまとめられる）
CREATE OR REPLACE FUNCTION public._notification_outbox_kick()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(current_setting('app.lineworks_dispatch_kicked', true), '') <> 'on' THEN
    PERFORM set_config('app.lineworks_dispatch_kicked', 'on', true);
    PERFORM public._kick_lineworks_dispatch();
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_notification_outbox_kick ON public.notification_outbox;
CREATE TRIGGER trg_notification_outbox_kick
  AFTER INSERT ON public.notification_outbox
  FOR EACH STATEMENT EXECUTE FUNCTION public._notification_outbox_kick();

-- ---------------------------------------------------------
-- Edge Function が使う: 送る行を取り出す（Q10: 最大 3 回、5 分おきに送り直す）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_notification_outbox(p_limit integer DEFAULT 200)
RETURNS SETOF public.notification_outbox
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.notification_outbox o
     SET status = 'sending', attempts = o.attempts + 1, last_attempt_at = now()
   WHERE o.id IN (
     SELECT id FROM public.notification_outbox
      WHERE status = 'pending'
         OR (status = 'failed'  AND attempts < 3 AND last_attempt_at < now() - interval '4 minutes')
         OR (status = 'sending' AND attempts < 3 AND last_attempt_at < now() - interval '10 minutes')
      ORDER BY id
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING o.*;
$$;

-- 5 分おき: 止まった送信を失敗にし、送り直す行があれば Edge Function を呼ぶ
CREATE OR REPLACE FUNCTION public._lineworks_dispatch_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.notification_outbox
     SET status = 'failed', last_error = coalesce(last_error, '送信が途中で止まりました。')
   WHERE status = 'sending' AND attempts >= 3 AND last_attempt_at < now() - interval '10 minutes';

  IF EXISTS (
    SELECT 1 FROM public.notification_outbox
     WHERE status = 'pending'
        OR (status = 'failed'  AND attempts < 3)
        OR (status = 'sending' AND attempts < 3 AND last_attempt_at < now() - interval '10 minutes')
  ) THEN
    PERFORM public._kick_lineworks_dispatch();
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._lineworks_dispatch_url() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._project_label(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._active_worker_id_by_name(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._enqueue_notification(text, text, bigint, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._notify_work_approval() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._notify_estimate_status() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._kick_lineworks_dispatch() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._notification_outbox_kick() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._lineworks_dispatch_tick() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_notification_outbox(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_outbox(integer) TO service_role;

-- ---------------------------------------------------------
-- 定期実行
-- ---------------------------------------------------------
SELECT cron.schedule('lineworks-dispatch-retry', '*/5 * * * *',
  $cron$ SELECT public._lineworks_dispatch_tick(); $cron$);

-- 90 日より古い行を消す（毎日 3:15 UTC）
SELECT cron.schedule('notification-outbox-cleanup', '15 3 * * *',
  $cron$ DELETE FROM public.notification_outbox WHERE created_at < now() - interval '90 days'; $cron$);
