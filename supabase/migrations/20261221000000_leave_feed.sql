-- トップ画面の「お知らせ」（docs/specs/paid-leave.md §15）。
-- 有給の申請の状態が変わるたびに 1 行書き足す出来事の記録（paid_leave_events）と、それを読む get_paid_leave_feed。
-- 1. 表 paid_leave_events（読めるのは事務・管理者だけ。書くのはトリガーだけ）
-- 2. トリガー: 申請（INSERT）・最後の段の許可・却下・取り下げ・取り消し（T1）。配置表の「元に戻す」は、戻した取り下げ・取り消しの記録を消す
-- 3. 出す前の分: 最近 30 日の申請と、最後に決まったことを今の申請の表から作る（T3）
-- 4. get_paid_leave_feed: 最近 N 日の出来事を、休む本人と決めた人の名前と一緒に返す（呼び出した人の権限で読む）
-- 前提: 20261215010000_paid_leave_requests.sql、20261219000000_leave_range.sql

-- ---------- 1. 表 ----------
CREATE TABLE IF NOT EXISTS public.paid_leave_events (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id           bigint NOT NULL REFERENCES public.paid_leave_requests(id) ON DELETE CASCADE,
  kind                 text   NOT NULL CHECK (kind IN ('requested', 'approved', 'rejected', 'withdrawn', 'cancelled')),
  occurred_at          timestamptz NOT NULL DEFAULT now(),
  decided_by_worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL
);
COMMENT ON TABLE public.paid_leave_events IS
  '有給の申請の出来事（トップ画面の「お知らせ」。paid-leave.md §15）。申請の状態が変わるたびにトリガーが 1 行書き足す';
COMMENT ON COLUMN public.paid_leave_events.occurred_at IS
  '取引の時刻（now()）。まとめて入れた・まとめて決めた申請は同じ時刻になり、画面で 1 件にまとめる';
COMMENT ON COLUMN public.paid_leave_events.decided_by_worker_id IS
  '許可・却下した社員（その段の承認者本人が決めたときだけ）。事務が代わりに決めたときは NULL（画面は「事務所」）';
CREATE INDEX IF NOT EXISTS paid_leave_events_occurred_idx ON public.paid_leave_events (occurred_at DESC);
CREATE INDEX IF NOT EXISTS paid_leave_events_request_idx ON public.paid_leave_events (request_id);

ALTER TABLE public.paid_leave_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS paid_leave_events_select ON public.paid_leave_events;
CREATE POLICY paid_leave_events_select ON public.paid_leave_events
  FOR SELECT TO authenticated USING (public.is_office_or_admin());
REVOKE ALL ON public.paid_leave_events FROM anon, authenticated, PUBLIC;
GRANT SELECT ON public.paid_leave_events TO authenticated;

-- ---------- 2. トリガー ----------
-- お知らせに残す決めた社員。その段の承認者本人が決めたときだけ（承認者のいない段・退職した承認者の段を事務が
-- 代わりに決めたときは NULL = 画面は「事務所」。事務の担当者が社員につながっていても名字は出さない。T6）
CREATE OR REPLACE FUNCTION public._paid_leave_event_decider(p_approver bigint, p_decided_by bigint)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN p_approver IS NOT NULL AND p_decided_by = p_approver THEN p_decided_by END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_event_decider(bigint, bigint) FROM anon, authenticated, PUBLIC;

CREATE OR REPLACE FUNCTION public._paid_leave_requests_log_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind text;
  v_decider bigint;
BEGIN
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status = 'pending' THEN
        v_kind := 'requested';
      END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
      -- 配置表の「元に戻す」: 戻した取り下げ・取り消しの記録を消す（元の申請・許可の記録は残っている）
      IF OLD.ended_by_removal AND NOT NEW.ended_by_removal
         AND OLD.status IN ('withdrawn', 'cancelled') AND NEW.status IN ('pending', 'approved') THEN
        DELETE FROM public.paid_leave_events e
         WHERE e.id = (SELECT e2.id FROM public.paid_leave_events e2
                        WHERE e2.request_id = NEW.id AND e2.kind = OLD.status
                        ORDER BY e2.occurred_at DESC, e2.id DESC LIMIT 1);
      ELSIF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') THEN
        v_kind := NEW.status;
        SELECT public._paid_leave_event_decider(st.approver_worker_id, st.decided_by_worker_id) INTO v_decider
          FROM public.paid_leave_request_steps st
         WHERE st.request_id = NEW.id AND st.decision = NEW.status
         ORDER BY st.decided_at DESC NULLS LAST, st.step DESC LIMIT 1;
      ELSIF OLD.status = 'pending' AND NEW.status = 'withdrawn' THEN
        v_kind := 'withdrawn';
      ELSIF OLD.status = 'approved' AND NEW.status = 'cancelled' THEN
        v_kind := 'cancelled';
      END IF;
    END IF;

    IF v_kind IS NOT NULL THEN
      INSERT INTO public.paid_leave_events (request_id, kind, decided_by_worker_id) VALUES (NEW.id, v_kind, v_decider);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- お知らせの記録に失敗しても、申請の操作は止めない
    RAISE WARNING '有給のお知らせを記録できませんでした: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._paid_leave_requests_log_event() FROM anon, authenticated, PUBLIC;

DROP TRIGGER IF EXISTS trg_paid_leave_requests_log_event ON public.paid_leave_requests;
CREATE TRIGGER trg_paid_leave_requests_log_event
  AFTER INSERT OR UPDATE OF status ON public.paid_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public._paid_leave_requests_log_event();

-- ---------- 3. 出す前の分（最近 30 日。2 回流しても増えない） ----------
INSERT INTO public.paid_leave_events (request_id, kind, occurred_at)
SELECT r.id, 'requested', r.created_at
  FROM public.paid_leave_requests r
 WHERE r.created_at >= now() - interval '30 days'
   AND NOT EXISTS (SELECT 1 FROM public.paid_leave_events e WHERE e.request_id = r.id AND e.kind = 'requested');

INSERT INTO public.paid_leave_events (request_id, kind, occurred_at, decided_by_worker_id)
SELECT r.id, r.status, r.decided_at,
       CASE WHEN r.status IN ('approved', 'rejected') THEN
         (SELECT public._paid_leave_event_decider(st.approver_worker_id, st.decided_by_worker_id)
            FROM public.paid_leave_request_steps st
           WHERE st.request_id = r.id AND st.decision = r.status
           ORDER BY st.decided_at DESC NULLS LAST, st.step DESC LIMIT 1)
       END
  FROM public.paid_leave_requests r
 WHERE r.status IN ('approved', 'rejected', 'withdrawn', 'cancelled')
   AND r.decided_at >= now() - interval '30 days'
   AND NOT EXISTS (SELECT 1 FROM public.paid_leave_events e WHERE e.request_id = r.id AND e.kind = r.status);

-- ---------- 4. 読む ----------
-- 呼び出した人の権限で読む（表の RLS で事務・管理者だけ。ほかの人には何も返らない）
CREATE OR REPLACE FUNCTION public.get_paid_leave_feed(p_days integer DEFAULT 30)
RETURNS TABLE (
  id bigint, kind text, occurred_at timestamptz, request_id bigint, group_id uuid,
  worker_id bigint, worker_name text, leave_date date, part text, decided_by_name text
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT e.id, e.kind, e.occurred_at, r.id, r.group_id, r.worker_id, btrim(w.name), r.leave_date, r.part,
         btrim(d.name)
    FROM public.paid_leave_events e
    JOIN public.paid_leave_requests r ON r.id = e.request_id
    LEFT JOIN public."Workers" w ON w.id = r.worker_id
    LEFT JOIN public."Workers" d ON d.id = e.decided_by_worker_id
   WHERE e.occurred_at >= now() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 30), 1), 366))
   ORDER BY e.occurred_at DESC, r.leave_date, e.id;
$$;

REVOKE EXECUTE ON FUNCTION public.get_paid_leave_feed(integer) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_paid_leave_feed(integer) TO authenticated;
