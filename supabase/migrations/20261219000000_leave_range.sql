-- 連続した休みの申請（docs/specs/paid-leave.md §12）。
-- 期間でまとめて入れた有給を「まとめ番号」（paid_leave_requests.group_id）でつなぎ、まとめて決め・まとめて取りやめられるようにする。
-- 申請は今と同じく 1 日 1 行・1 日 1 件のまま（C1）。管理簿・配置表は 1 日ずつのまま（C9）。
-- 1. paid_leave_requests.group_id と、申請を作るときに付けるトリガー（この取引の中だけの設定 app.paid_leave_group から）
-- 2. 通知: まとまりの操作（app.paid_leave_batch にまとめ番号を入れた取引）では 1 日ごとの通知を止め、まとめて 1 通にする（C6）。
--    取り下げ・元に戻すの「前に知らせたか」は、同じまとまりの申請への通知も見る。前日の催促はまとまりの最初の承認待ちの日の前日に 1 回
-- 3. save_worker_leave_range: 期間（日の配列）の有給を 1 回で入れる（C1〜C4・C8）
-- 4. decide_paid_leave_group: まとめて承認・却下（C5）
-- 5. cancel_paid_leave_group: まとめて取りやめる（C7）
-- 6. get_paid_leave_approval_queue: group_id を返す
-- 前提: 20261217000000_paid_leave_notifications.sql、20261218000000_leave_unify.sql

-- ---------- 1. まとめ番号 ----------
ALTER TABLE public.paid_leave_requests ADD COLUMN IF NOT EXISTS group_id uuid;
COMMENT ON COLUMN public.paid_leave_requests.group_id IS
  '期間でまとめて入れた有給のまとめ番号（§12）。1 日ずつ入れた申請は NULL';
CREATE INDEX IF NOT EXISTS paid_leave_requests_group_idx ON public.paid_leave_requests (group_id) WHERE group_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public._paid_leave_requests_set_group()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.group_id IS NULL THEN
    NEW.group_id := NULLIF(COALESCE(current_setting('app.paid_leave_group', true), ''), '')::uuid;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_requests_set_group() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_paid_leave_requests_set_group ON public.paid_leave_requests;
CREATE TRIGGER trg_paid_leave_requests_set_group
  BEFORE INSERT ON public.paid_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._paid_leave_requests_set_group();

-- ---------- 2. 通知 ----------
-- まとまりの操作の中か（1 日ごとの通知を止める）。設定は取引の終わりまで残す（承認待ちの通知は取引の終わりに積むため）
CREATE OR REPLACE FUNCTION public._paid_leave_in_batch(p_group uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_group IS NOT NULL AND p_group::text = COALESCE(current_setting('app.paid_leave_batch', true), '');
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_in_batch(uuid) FROM anon, authenticated, PUBLIC;

-- その申請（まとまりの申請ならまとまりのどれか）に、その種類の通知を積んだことがあるか
CREATE OR REPLACE FUNCTION public._paid_leave_was_notified(p_kind text, p_request_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.notification_outbox o
     WHERE o.kind = p_kind AND o.source_table = 'paid_leave_requests'
       AND o.source_id IN (
         SELECT r2.id FROM public.paid_leave_requests r1
           JOIN public.paid_leave_requests r2 ON r2.id = r1.id OR (r1.group_id IS NOT NULL AND r2.group_id = r1.group_id)
          WHERE r1.id = p_request_id));
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_was_notified(text, bigint) FROM anon, authenticated, PUBLIC;

-- 「12/24（水）〜12/29（月）（5 日）」。1 日だけなら「12/24（水）終日」
CREATE OR REPLACE FUNCTION public._paid_leave_range_text(p_ids bigint[])
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN count(*) = 0 THEN ''
           WHEN count(*) = 1 THEN public._paid_leave_when(min(r.leave_date), min(r.part))
           ELSE public._paid_leave_when(min(r.leave_date), NULL) || '〜' || public._paid_leave_when(max(r.leave_date), NULL)
                || '（' || trim_scale(sum(r.days))::text || ' 日）'
         END
    FROM public.paid_leave_requests r
   WHERE r.id = ANY (p_ids);
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_range_text(bigint[]) FROM anon, authenticated, PUBLIC;

-- まとめた申請の承認待ちの通知（今の段の承認者ごとに 1 通。承認者なし・退職なら事務・管理者へ）
CREATE OR REPLACE FUNCTION public._notify_paid_leave_pending_many(p_ids bigint[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  g record;
  v_name text;
  v_first public.paid_leave_requests;
  v_total integer;
  v_body text;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN;
  END IF;

  FOR g IN
    SELECT x.approver, array_agg(x.id ORDER BY x.leave_date, x.id) AS ids, bool_or(x.insufficient_balance) AS short
      FROM (SELECT r.id, r.leave_date, r.insufficient_balance, public._paid_leave_current_approver(r.id) AS approver
              FROM public.paid_leave_requests r
             WHERE r.id = ANY (p_ids) AND r.status = 'pending') x
     GROUP BY x.approver
     ORDER BY min(x.leave_date)
  LOOP
    SELECT * INTO v_first FROM public.paid_leave_requests WHERE id = g.ids[1];
    SELECT btrim(name) INTO v_name FROM public."Workers" WHERE id = v_first.worker_id;
    SELECT count(*) INTO v_total FROM public.paid_leave_request_steps WHERE request_id = v_first.id;
    v_body := E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_range_text(g.ids)
      || E'\n' || CASE v_first.source WHEN 'admin' THEN '代理（' || coalesce(v_first.requested_by_name, '事務所') || ' が入力）'
                                      ELSE '本人が入力' END
      || '・期間でまとめて申請'
      || CASE WHEN v_total > 1 THEN '・' || v_first.current_step || '/' || v_total || ' 段目' ELSE '' END
      || CASE WHEN nullif(btrim(coalesce(v_first.reason, '')), '') IS NOT NULL THEN E'\n理由: ' || left(btrim(v_first.reason), 200) ELSE '' END
      || CASE WHEN g.short THEN E'\n※ 残日数が足りません' ELSE '' END;

    IF g.approver IS NOT NULL THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_pending', v_first.id, g.approver,
        '【有給の承認待ち】' || v_body || E'\n「休み」の画面から、まとめて承認できます。');
    ELSE
      PERFORM public._enqueue_paid_leave_to_office('paid_leave_pending', v_first.id,
        '【有給の承認待ち（承認者なし）】' || v_body
          || E'\n管理者画面の「従業員」→「有給」→「申請」から決めてください。', v_first.worker_id);
    END IF;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._notify_paid_leave_pending_many(bigint[]) FROM anon, authenticated, PUBLIC;

-- 1 件の承認待ちの通知: まとまりの操作の中なら積まない（まとめて 1 通にする）。案内の画面名を「休み」に合わせる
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
  IF NOT FOUND OR r.status <> 'pending' OR public._paid_leave_in_batch(r.group_id) THEN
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
      '【有給の承認待ち】' || v_body || E'\n「休み」の画面から承認してください。');
  ELSE
    PERFORM public._enqueue_paid_leave_to_office('paid_leave_pending', r.id,
      '【有給の承認待ち（承認者なし）】' || v_body
        || E'\n管理者画面の「従業員」→「有給」→「申請」から決めてください。', r.worker_id);
  END IF;
END;
$$;

-- 申請の状態・段が変わったとき（20261217000000 版に、まとまりの操作の中は積まないことと、まとまりの通知の見方を足した）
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
  -- まとめて決めた・取りやめた: その RPC がまとめて 1 通積む
  IF public._paid_leave_in_batch(NEW.group_id) THEN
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
           WHERE o.kind = 'paid_leave_cancelled' AND o.source_table = 'paid_leave_requests'
             AND o.source_id IN (SELECT r2.id FROM public.paid_leave_requests r2
                                  WHERE r2.id = NEW.id OR (NEW.group_id IS NOT NULL AND r2.group_id = NEW.group_id))
           ORDER BY o.recipient_type, o.recipient_id
        LOOP
          PERFORM public._enqueue_notification('paid_leave_approved', 'paid_leave_requests', NEW.id,
            v_recipient.recipient_type, v_recipient.recipient_id,
            '【有給の取り消しを元に戻しました】' || E'\n' || coalesce(v_name, '') || ' ' || v_when
              || E'\n配置表に戻り、承認済みのままです。');
        END LOOP;
      ELSIF OLD.status = 'withdrawn' AND NEW.status = 'pending'
            AND public._paid_leave_was_notified('paid_leave_withdrawn', NEW.id) THEN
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
          AND public._paid_leave_was_notified('paid_leave_pending', NEW.id) THEN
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

-- 取得日の前日の催促。まとめた申請は、まとまりの最初の承認待ちの日の前日に 1 回だけ（C6）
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
  v_ids bigint[];
  v_message text;
  v_count integer := 0;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_approval_pending THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT q.id, q.worker_id, q.leave_date, q.part, q.group_id, btrim(w.name) AS name
      FROM public.paid_leave_requests q JOIN public."Workers" w ON w.id = q.worker_id
     WHERE q.status = 'pending' AND q.leave_date = p_today + 1
       AND (q.group_id IS NULL
            OR q.id = (SELECT g.id FROM public.paid_leave_requests g
                        WHERE g.group_id = q.group_id AND g.status = 'pending'
                        ORDER BY g.leave_date, g.id LIMIT 1))
       AND NOT public._paid_leave_was_notified('paid_leave_reminder', q.id)
     ORDER BY q.id
  LOOP
    v_approver := public._paid_leave_current_approver(r.id);
    IF r.group_id IS NULL THEN
      v_message := '【明日の有給がまだ承認待ちです】' || E'\n' || coalesce(r.name, '') || ' ' || public._paid_leave_when(r.leave_date, r.part);
    ELSE
      SELECT array_agg(g.id ORDER BY g.leave_date, g.id) INTO v_ids
        FROM public.paid_leave_requests g WHERE g.group_id = r.group_id AND g.status = 'pending';
      v_message := '【明日からの有給がまだ承認待ちです】' || E'\n' || coalesce(r.name, '') || ' ' || public._paid_leave_range_text(v_ids);
    END IF;
    IF v_approver IS NOT NULL THEN
      PERFORM public._enqueue_paid_leave_to_worker('paid_leave_reminder', r.id, v_approver,
        v_message || E'\n「休み」の画面から承認してください。');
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

REVOKE EXECUTE ON FUNCTION public._notify_paid_leave_pending(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._paid_leave_requests_notify() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._enqueue_paid_leave_reminders(date) FROM PUBLIC, anon, authenticated;

-- ---------- 3. 期間の有給の保存 ----------
-- 休みを入れる作業員を決める（save_worker_day_leave と同じ: 個人の作業員は本人、事務・管理者は渡された人、
-- 社員につながったほかの担当者は自分だけ）
CREATE OR REPLACE FUNCTION public._leave_target_worker(
  p_worker_id bigint, p_worker_name text, OUT worker_id bigint, OUT worker_name text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_office_or_admin() OR COALESCE(public.current_staff_role() = 'worker', false) THEN
    SELECT e.worker_id, e.worker_name INTO worker_id, worker_name
      FROM public._effective_worker(p_worker_id, p_worker_name) e;
  ELSIF p_worker_id IS NOT NULL AND p_worker_id = public.current_employee_id() THEN
    SELECT w.id, NULLIF(btrim(w.name), '') INTO worker_id, worker_name FROM "Workers" w WHERE w.id = p_worker_id;
  ELSE
    RAISE EXCEPTION '休みを登録する権限がありません。' USING ERRCODE = '42501';
  END IF;
  IF worker_id IS NULL OR worker_name IS NULL THEN
    RAISE EXCEPTION '休みの登録内容が不正です。' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_declared_worker(worker_id, worker_name) THEN
    RAISE EXCEPTION '作業員の ID と名前が一致しません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Workers" w WHERE w.id = worker_id AND w.subcontractor_id IS NULL) THEN
    RAISE EXCEPTION '作業員が見つかりません。' USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._leave_target_worker(bigint, text) FROM anon, authenticated, PUBLIC;

-- 期間でまとめて入れる有給（終日だけ。C4）。p_dates は画面で選んだ日（会社の休み・休みの入った日は画面が外す。ここでも確かめる）。
-- 2 日以上ならまとめ番号を付け、承認者への通知を 1 通にする。戻り値: { group_id, dates }
CREATE OR REPLACE FUNCTION public.save_worker_leave_range(
  p_worker_id bigint, p_worker_name text, p_dates date[], p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
  v_office boolean := public.is_office_or_admin();
  v_today date := public._today_jst();
  v_start date := (SELECT s.paid_leave_requests_start_on FROM system_settings s WHERE s.id = 1);
  v_dates date[];
  v_n integer;
  v_date date;
  v_future integer;
  v_first_future date;
  v_available numeric;
  v_order bigint;
  v_group uuid;
  v_ids bigint[];
BEGIN
  SELECT t.worker_id, t.worker_name INTO v_worker_id, v_worker FROM public._leave_target_worker(p_worker_id, p_worker_name) t;

  SELECT array_agg(DISTINCT d ORDER BY d) INTO v_dates FROM unnest(COALESCE(p_dates, ARRAY[]::date[])) d WHERE d IS NOT NULL;
  v_n := COALESCE(cardinality(v_dates), 0);
  IF v_n = 0 THEN
    RAISE EXCEPTION '有給を入れる日を選んでください。' USING ERRCODE = '22023';
  END IF;
  IF v_dates[v_n] - v_dates[1] + 1 > 31 THEN
    RAISE EXCEPTION '期間でまとめて入れられるのは 31 日までです。' USING ERRCODE = '22023';
  END IF;
  -- 作業員本人が選べる日は、過去 60 日から 1 年先まで（C8。代理入力の担当者・事務所は制限しない）
  IF NOT v_office AND (v_dates[1] < v_today - 60 OR v_dates[v_n] > v_today + 365) THEN
    RAISE EXCEPTION '休みの画面から入れられるのは % から % までの日です。それ以外の日は事務所に連絡してください。',
      v_today - 60, v_today + 365 USING ERRCODE = '22023';
  END IF;

  -- 1 日の保存と同じ鍵で、同じ人の休みの保存を順に並べる
  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));

  FOREACH v_date IN ARRAY v_dates LOOP
    IF public._is_non_working_day(v_date) THEN
      RAISE EXCEPTION '% は会社の休みです。期間の入力では有給にできません。', v_date USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM "Assignments" a
                WHERE a."workerId" = v_worker_id AND a.date = v_date AND a."projectId" IS NULL
                  AND public._leave_weight(a.title) IS NOT NULL) THEN
      RAISE EXCEPTION '% にはもう休みが入っています。画面を読み込み直してください。', v_date USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- 今日以後の日の合計を、使える残りと先に比べる（C1・C8。過去の日は止めず、承認者に知らせる）
  SELECT count(*), min(d) INTO v_future, v_first_future
    FROM unnest(v_dates) d WHERE d >= v_today AND (v_start IS NULL OR d >= v_start);
  IF v_future > 0 THEN
    v_available := public._paid_leave_available(v_worker_id, v_first_future);
    IF v_available < v_future THEN
      RAISE EXCEPTION '有給の残りが足りません（今日以後の % 日に対して、使える残りは % 日です）。', v_future, trim_scale(v_available)
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_n >= 2 THEN
    v_group := gen_random_uuid();
  END IF;
  -- 同期トリガーが読む（申請の理由とまとめ番号）。まとめ番号の通知止め（app.paid_leave_batch）は取引の終わりまで残す
  PERFORM set_config('app.paid_leave_reason', COALESCE(btrim(p_reason), ''), true);
  PERFORM set_config('app.paid_leave_group', COALESCE(v_group::text, ''), true);
  PERFORM set_config('app.paid_leave_batch', COALESCE(v_group::text, ''), true);

  FOREACH v_date IN ARRAY v_dates LOOP
    -- 付与の期限をまたぐ期間のため、1 日ずつも確かめる（前の日の申請は承認待ちとして引かれている）
    IF v_date >= v_today AND (v_start IS NULL OR v_date >= v_start) THEN
      v_available := public._paid_leave_available(v_worker_id, v_date);
      IF v_available < 1 THEN
        RAISE EXCEPTION '有給の残りが足りません（% の使える残り % 日）。', v_date, trim_scale(v_available) USING ERRCODE = '22023';
      END IF;
    END IF;
    SELECT COALESCE(max(a.assignment_order), 0) + 1 INTO v_order
      FROM "Assignments" a WHERE a."workerId" = v_worker_id AND a.date = v_date;
    INSERT INTO "Assignments" (date, "workerId", "projectId", "projectTaskId", title, assignment_order)
    VALUES (v_date, v_worker_id, NULL, NULL, '有給', v_order);
  END LOOP;

  PERFORM set_config('app.paid_leave_reason', '', true);
  PERFORM set_config('app.paid_leave_group', '', true);

  IF v_group IS NOT NULL THEN
    SELECT array_agg(r.id) INTO v_ids FROM paid_leave_requests r WHERE r.group_id = v_group;
    BEGIN
      PERFORM public._notify_paid_leave_pending_many(v_ids);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('group_id', v_group, 'dates', to_jsonb(v_dates));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_worker_leave_range(bigint, text, date[], text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_worker_leave_range(bigint, text, date[], text) TO authenticated;

-- ---------- 4. まとめて承認・却下 ----------
-- まとまりのうち、呼んだ人が今の段で決められる承認待ちを、すべて同じ決定にする（1 つでも失敗したら何も決めない）。
-- 戻り値: { approved, pending（次の段へ）, rejected }
CREATE OR REPLACE FUNCTION public.decide_paid_leave_group(p_group_id uuid, p_decision text, p_comment text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me bigint := public.current_employee_id();
  v_office boolean := public.is_office_or_admin();
  r record;
  v_result text;
  v_worker bigint;
  v_approved bigint[] := ARRAY[]::bigint[];
  v_next bigint[] := ARRAY[]::bigint[];
  v_rejected bigint[] := ARRAY[]::bigint[];
  s public.system_settings;
  v_comment text := NULLIF(btrim(p_comment), '');
BEGIN
  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'まとまりが見つかりません。' USING ERRCODE = '22023';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '承認か却下を選んでください。' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.paid_leave_batch', p_group_id::text, true);

  FOR r IN
    SELECT q.id, q.worker_id, st.approver_worker_id,
           (a.id IS NOT NULL AND NOT public.is_resigned(a.resignation_date::text)) AS approver_active
      FROM paid_leave_requests q
      JOIN paid_leave_request_steps st ON st.request_id = q.id AND st.step = q.current_step
      LEFT JOIN "Workers" a ON a.id = st.approver_worker_id
     WHERE q.group_id = p_group_id AND q.status = 'pending'
     ORDER BY q.leave_date, q.id
  LOOP
    CONTINUE WHEN v_me IS NOT NULL AND v_me = r.worker_id;
    CONTINUE WHEN NOT ((r.approver_active AND v_me IS NOT NULL AND v_me = r.approver_worker_id)
                       OR (NOT r.approver_active AND v_office));
    v_worker := r.worker_id;
    v_result := public.decide_paid_leave(r.id, p_decision, v_comment);
    IF v_result = 'approved' THEN
      v_approved := v_approved || r.id;
    ELSIF v_result = 'pending' THEN
      v_next := v_next || r.id;
    ELSE
      v_rejected := v_rejected || r.id;
    END IF;
  END LOOP;

  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'このまとまりに、あなたが決められる承認待ちはありません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;

  BEGIN
    IF cardinality(v_next) > 0 THEN
      PERFORM public._notify_paid_leave_pending_many(v_next);
    END IF;
    SELECT * INTO s FROM public.system_settings WHERE id = 1;
    IF FOUND AND s.lineworks_enabled AND s.lineworks_notify_approval_result THEN
      IF cardinality(v_approved) > 0 THEN
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_approved', v_approved[1], v_worker,
          '【有給が承認されました】' || E'\n' || public._paid_leave_range_text(v_approved) || E'\n配置表に入りました。');
      END IF;
      IF cardinality(v_rejected) > 0 THEN
        PERFORM public._enqueue_paid_leave_to_worker('paid_leave_rejected', v_rejected[1], v_worker,
          '【有給が却下されました】' || E'\n' || public._paid_leave_range_text(v_rejected)
            || CASE WHEN v_comment IS NOT NULL THEN E'\n理由: ' || left(v_comment, 200) ELSE '' END);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
  END;

  RETURN jsonb_build_object('approved', cardinality(v_approved), 'pending', cardinality(v_next), 'rejected', cardinality(v_rejected));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.decide_paid_leave_group(uuid, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.decide_paid_leave_group(uuid, text, text) TO authenticated;

-- ---------- 5. まとめて取りやめる ----------
-- まとまりのうち、まだ変えられる日（事務・管理者はすべて、ほかは承認待ちと明日以後の承認済み）の配置表の行を消す
-- （承認待ちは取り下げ、承認済みは取り消し）。変えられない日は残す。入れ直しで元に戻さない（ended_by_removal を外す）。
-- 戻り値: { withdrawn, cancelled, locked_dates }
CREATE OR REPLACE FUNCTION public.cancel_paid_leave_group(
  p_worker_id bigint, p_worker_name text, p_group_id uuid, p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker_id bigint;
  v_worker text;
  v_office boolean := public.is_office_or_admin();
  v_today date := public._today_jst();
  r record;
  v_withdrawn bigint[] := ARRAY[]::bigint[];
  v_withdrawn_approver bigint[] := ARRAY[]::bigint[];
  v_withdrawn_notified boolean[] := ARRAY[]::boolean[];
  v_cancelled bigint[] := ARRAY[]::bigint[];
  v_locked date[] := ARRAY[]::date[];
  v_reason text := COALESCE(NULLIF(btrim(p_reason), ''), 'まとめて取りやめた');
  s public.system_settings;
  v_name text;
  v_applicant_uid uuid;
  v_target record;
  v_ids bigint[];
  v_message text;
BEGIN
  SELECT t.worker_id, t.worker_name INTO v_worker_id, v_worker FROM public._leave_target_worker(p_worker_id, p_worker_name) t;
  IF p_group_id IS NULL OR NOT EXISTS (SELECT 1 FROM paid_leave_requests q WHERE q.group_id = p_group_id AND q.worker_id = v_worker_id) THEN
    RAISE EXCEPTION 'まとまりが見つかりません。画面を読み込み直してください。' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('save_worker_day_leave:' || v_worker_id::text, 0));
  PERFORM set_config('app.paid_leave_batch', p_group_id::text, true);

  FOR r IN
    SELECT q.* FROM paid_leave_requests q
     WHERE q.group_id = p_group_id AND q.worker_id = v_worker_id AND q.status IN ('pending', 'approved')
     ORDER BY q.leave_date, q.id
     FOR UPDATE
  LOOP
    IF NOT v_office AND r.status = 'approved' AND r.leave_date <= v_today THEN
      v_locked := v_locked || r.leave_date;
      CONTINUE;
    END IF;
    IF r.status = 'pending' THEN
      v_withdrawn := v_withdrawn || r.id;
      v_withdrawn_approver := v_withdrawn_approver || COALESCE(public._paid_leave_current_approver(r.id), 0);
      v_withdrawn_notified := v_withdrawn_notified || public._paid_leave_was_notified('paid_leave_pending', r.id);
    ELSE
      v_cancelled := v_cancelled || r.id;
    END IF;
    IF r.assignment_id IS NOT NULL AND EXISTS (SELECT 1 FROM "Assignments" a WHERE a.id = r.assignment_id) THEN
      -- 同期トリガーが取り下げ・取り消しにする
      DELETE FROM "Assignments" WHERE id = r.assignment_id;
    ELSIF r.status = 'pending' THEN
      UPDATE paid_leave_requests SET status = 'withdrawn', current_step = NULL, decided_at = now(), assignment_id = NULL
       WHERE id = r.id;
    ELSE
      UPDATE paid_leave_requests SET status = 'cancelled', cancelled_by = auth.uid(), decided_at = now(), assignment_id = NULL
       WHERE id = r.id;
      DELETE FROM paid_leave_usages WHERE request_id = r.id;
    END IF;
  END LOOP;

  IF cardinality(v_withdrawn) = 0 AND cardinality(v_cancelled) = 0 THEN
    IF cardinality(v_locked) > 0 THEN
      RAISE EXCEPTION '承認済みの有給は、休む日の当日以後は取りやめられません。事務所に連絡してください。' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION 'このまとまりに、取りやめられる日はありません。' USING ERRCODE = '22023';
  END IF;

  UPDATE paid_leave_requests SET cancel_reason = v_reason, ended_by_removal = false
   WHERE id = ANY (v_withdrawn || v_cancelled);

  BEGIN
    SELECT * INTO s FROM public.system_settings WHERE id = 1;
    IF FOUND AND s.lineworks_enabled THEN
      SELECT btrim(w.name), w.auth_user_id INTO v_name, v_applicant_uid FROM "Workers" w WHERE w.id = v_worker_id;
      -- 承認待ちを知らせていた承認者へ（承認者ごとに 1 通。0 = 承認者なし → 事務・管理者）
      IF s.lineworks_notify_approval_pending THEN
        FOR v_target IN
          SELECT x.approver, array_agg(x.id ORDER BY x.id) AS ids
            FROM unnest(v_withdrawn, v_withdrawn_approver, v_withdrawn_notified) AS x(id, approver, notified)
           WHERE x.notified
           GROUP BY x.approver
        LOOP
          v_message := '【有給の申請が取り下げられました】' || E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_range_text(v_target.ids)
            || E'\n理由: ' || left(v_reason, 200) || E'\n承認は要りません。';
          IF v_target.approver <> 0 THEN
            PERFORM public._enqueue_paid_leave_to_worker('paid_leave_withdrawn', v_target.ids[1], v_target.approver, v_message);
          ELSE
            PERFORM public._enqueue_paid_leave_to_office('paid_leave_withdrawn', v_target.ids[1], v_message, v_worker_id);
          END IF;
        END LOOP;
      END IF;
      IF s.lineworks_notify_approval_result AND cardinality(v_cancelled) > 0 THEN
        IF v_applicant_uid IS NOT NULL AND auth.uid() = v_applicant_uid THEN
          -- 本人が取り消した → 承認した人たち（1 人 1 通）
          FOR v_target IN
            SELECT st.decided_by_worker_id AS approver, array_agg(DISTINCT st.request_id) AS ids
              FROM paid_leave_request_steps st
             WHERE st.request_id = ANY (v_cancelled) AND st.decision = 'approved'
               AND st.decided_by_worker_id IS NOT NULL AND st.decided_by_worker_id <> v_worker_id
             GROUP BY st.decided_by_worker_id
          LOOP
            SELECT array_agg(i ORDER BY i) INTO v_ids FROM unnest(v_target.ids) i;
            PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', v_ids[1], v_target.approver,
              '【承認した有給が取り消されました】' || E'\n' || coalesce(v_name, '') || ' ' || public._paid_leave_range_text(v_ids)
                || E'\n理由: ' || left(v_reason, 200));
          END LOOP;
        ELSE
          -- 事務・管理者・代理入力が取り消した → 本人
          PERFORM public._enqueue_paid_leave_to_worker('paid_leave_cancelled', v_cancelled[1], v_worker_id,
            '【有給が取り消されました】' || E'\n' || public._paid_leave_range_text(v_cancelled)
              || E'\n理由: ' || left(v_reason, 200) || E'\n配置表からも消えました。');
        END IF;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '有給の通知を積めませんでした: %', SQLERRM;
  END;

  RETURN jsonb_build_object('withdrawn', cardinality(v_withdrawn), 'cancelled', cardinality(v_cancelled),
                            'locked_dates', to_jsonb(v_locked));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cancel_paid_leave_group(bigint, text, uuid, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_paid_leave_group(bigint, text, uuid, text) TO authenticated;

-- ---------- 6. 承認待ちの一覧にまとめ番号 ----------
DROP FUNCTION IF EXISTS public.get_paid_leave_approval_queue();

CREATE OR REPLACE FUNCTION public.get_paid_leave_approval_queue()
RETURNS TABLE (
  request_id bigint, worker_id bigint, worker_name text, leave_date date, part text, days numeric,
  source text, step integer, step_count integer, insufficient_balance boolean, reason text,
  available_days numeric, created_at timestamptz, proxy boolean, requested_by_name text, group_id uuid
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
         r.requested_by_name,
         r.group_id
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
