-- 資格の期限アラートの LINE WORKS 通知（月 1 回。docs/roadmap.md P1-9）
--
-- 承認の通知（20261202010000_lineworks_approval_notifications.sql）の仕組みに乗せる。
-- 毎月 1 日 9:00（日本時間）に pg_cron が _enqueue_cert_expiry_digest() を呼び、期限切れ・期限が近い資格の一覧を
-- 事務・管理者（office_staff の role が admin / office）宛てに notification_outbox へ積む。
-- 積んだ行は、ほかの通知と同じく Edge Function lineworks-dispatch が送る（outbox の INSERT トリガーで呼ばれ、5 分おきに送り直す）。
--
-- 拾う資格の決まりは画面（src/utils/certificationExpiry.js）と同じ:
-- - 期限が近い: 日本時間の今日から 60 日後まで（当日を含む）。期限切れ: 今日より前
-- - 退職済み（退職日が今日以前）・協力業者の作業員（subcontractor_id あり）・名前が空の作業員は除く
-- - 有効期限が空・日付として読めない資格は数えない

-- ---------------------------------------------------------
-- 設定: 種類ごとの ON/OFF（全体の ON/OFF は lineworks_enabled）
-- ---------------------------------------------------------
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS lineworks_notify_cert_expiry boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------
-- 通知の種類に cert_expiry を足す
-- ---------------------------------------------------------
ALTER TABLE public.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check;
ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_outbox_kind_check CHECK (kind IN (
  'overtime_pending', 'allowance_pending',
  'overtime_approved', 'allowance_approved',
  'estimate_pending', 'estimate_approved', 'estimate_returned',
  'cert_expiry'));

-- ---------------------------------------------------------
-- 日付として読めれば date、読めなければ NULL（'YYYY-MM-DD' / 'YYYY/MM/DD'、後ろに時刻が付いていてもよい）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public._try_parse_date(p text)
RETURNS date
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  m text[];
BEGIN
  m := regexp_match(btrim(coalesce(p, '')), '^(\d{4})[-/](\d{1,2})[-/](\d{1,2})');
  IF m IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN make_date(m[1]::int, m[2]::int, m[3]::int);
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;  -- 2026-02-30 のような存在しない日付
END;
$$;

-- ---------------------------------------------------------
-- 期限切れ・期限が近い資格の一覧を、事務・管理者宛てに積む
-- ---------------------------------------------------------
-- p_today: 日本時間の今日（テスト用に差し替えられる）。p_days: 期限が近いとみなす日数
-- 戻り値: 積んだ行の数
--
-- - 宛先は office_staff の role が admin / office の担当者のうち、LINE WORKS ID が分かる人だけ
--   （担当者の ID、空なら同じログインに紐づく在籍中の作業員の ID。lineworks-dispatch と同じ引き方）。
--   ID の無い人まで積むと、毎月「宛先なし」が設定画面の送れなかった通知に並ぶため
--   （システム管理者は設定画面で ID を入れられないので宛先にしない）
-- - 同じ月に 2 回呼ばれても、同じ宛先には 1 回だけ積む（source_id に年月 YYYYMM を入れて見分ける）
-- - 該当する資格が無い月は何も積まない
-- - 本文は 800 文字までに収め、入りきらない分は「ほか N 件」にする。金額は入れない
CREATE OR REPLACE FUNCTION public._enqueue_cert_expiry_digest(
  p_today date DEFAULT (now() AT TIME ZONE 'Asia/Tokyo')::date,
  p_days integer DEFAULT 60)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.system_settings;
  v_month bigint := to_char(p_today, 'YYYYMM')::bigint;
  v_expired integer := 0;
  v_soon integer := 0;
  v_total integer := 0;
  v_shown integer := 0;
  v_head text;
  v_tail text := E'\n管理者画面の「設定」→「資格管理」から確認・更新してください。';
  v_body text := '';
  v_line text;
  v_more text;
  v_message text;
  v_count integer;
  r record;
BEGIN
  SELECT * INTO s FROM public.system_settings WHERE id = 1;
  IF NOT FOUND OR NOT s.lineworks_enabled OR NOT s.lineworks_notify_cert_expiry THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT btrim(w.name) AS worker_name,
           coalesce(nullif(btrim(c.name), ''), '（名称なし）') AS cert_name,
           e.expiry,
           e.expiry - p_today AS days_left
      FROM public."WorkerCertifications" c
      JOIN public."Workers" w ON w.id = c."workerId"
      CROSS JOIN LATERAL (SELECT public._try_parse_date(c."expiryDate"::text) AS expiry) e
     WHERE w.subcontractor_id IS NULL
       AND nullif(btrim(coalesce(w.name, '')), '') IS NOT NULL
       AND NOT coalesce(public._try_parse_date(w.resignation_date::text) <= p_today, false)
       AND e.expiry IS NOT NULL
       AND e.expiry <= p_today + p_days
     ORDER BY e.expiry, btrim(w.name), c.id
  LOOP
    v_total := v_total + 1;
    IF r.days_left < 0 THEN v_expired := v_expired + 1; ELSE v_soon := v_soon + 1; END IF;

    v_line := E'\n・' || left(r.worker_name, 30) || ' ' || left(r.cert_name, 40) || ' '
      || to_char(r.expiry, 'YYYY/MM/DD')
      || CASE WHEN r.days_left < 0 THEN '（期限切れ）'
              WHEN r.days_left = 0 THEN '（今日まで）'
              ELSE '（あと ' || r.days_left || ' 日）' END;
    -- 見出し・「ほか N 件」・結びの分を残して 800 文字に収める
    IF v_shown = v_total - 1 AND length(v_body || v_line) <= 560 THEN
      v_body := v_body || v_line;
      v_shown := v_shown + 1;
    END IF;
  END LOOP;

  IF v_total = 0 THEN
    RETURN 0;
  END IF;

  v_head := '【資格の期限のお知らせ】'
    || E'\n' || concat_ws('・',
         CASE WHEN v_expired > 0 THEN '期限切れ ' || v_expired || ' 件' END,
         CASE WHEN v_soon > 0 THEN p_days || ' 日以内に期限 ' || v_soon || ' 件' END);
  v_more := CASE WHEN v_total > v_shown THEN E'\nほか ' || (v_total - v_shown) || ' 件' ELSE '' END;
  v_message := left(v_head || v_body || v_more || v_tail, 800);

  INSERT INTO public.notification_outbox (kind, source_table, source_id, recipient_type, recipient_id, message)
  SELECT 'cert_expiry', 'WorkerCertifications', v_month, 'staff', st.id, v_message
    FROM public.office_staff st
   WHERE st.role IN ('admin', 'office')
     AND (nullif(btrim(coalesce(st.lineworks_user_id, '')), '') IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM public."Workers" lw
             WHERE st.auth_user_id IS NOT NULL
               AND lw.auth_user_id = st.auth_user_id
               AND lw.resignation_date IS NULL
               AND nullif(btrim(coalesce(lw.lineworks_user_id, '')), '') IS NOT NULL))
     AND NOT EXISTS (
       SELECT 1 FROM public.notification_outbox o
        WHERE o.kind = 'cert_expiry' AND o.source_id = v_month
          AND o.recipient_type = 'staff' AND o.recipient_id = st.id)
   ORDER BY st.id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._try_parse_date(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._enqueue_cert_expiry_digest(date, integer) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------
-- 定期実行: 毎月 1 日 0:00 UTC（日本時間 9:00）
-- ---------------------------------------------------------
SELECT cron.schedule('cert-expiry-digest', '0 0 1 * *',
  $cron$ SELECT public._enqueue_cert_expiry_digest(); $cron$);
