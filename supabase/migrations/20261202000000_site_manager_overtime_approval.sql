-- =========================================================
-- 現場管理者による残業承認の分離（docs/specs/site-manager-overtime-approval.md）
--
-- 【問題】
-- 残業の承認者は現場ごとに担当職長（Projects.foreman_worker_id）1 人だけで、全員の残業を職長が承認している。
-- 元請けの現場では、管理側（現場管理者）と作業員側で残業の承認者を分けてほしいという要望がある。
--
-- 【対処】
-- - Projects に現場管理者 4 枠（site_manager_1〜4_worker_id）を足す。1 番目が管理者の残業の承認者。
-- - 上詰め（1 番目を空けない）と、職長・管理者 4 枠の重複なしを CHECK 制約で守る。
-- - approve_overtime: 申請者が管理者 1〜4 番目なら管理者 1 番目だけが、それ以外なら職長だけが承認できる。
--   事務・管理者（is_office_or_admin）は今までどおりどちらも承認できる。管理者が 0 人の現場は今と同じ。
-- - OvertimeApprovals の作業員向け SELECT ポリシーも同じ振り分けにする（職長は管理者の申請を読めない）。
-- - projects_directory に 4 列を足す（作業員画面で振り分けと「承認者：〇〇」を出すため）。
-- - 作業手当（WorkAllowanceApprovals）と、職長のほかの権限（is_declared_foreman）は変えない。
--
-- 【巻き戻し】approve_overtime を 20261120030000 の定義で、ポリシー overtime_approvals_select_worker を
--   20261120020000 の定義で作り直す。追加した列・関数・ビューの列は残っても旧画面の動きは変わらない
--   （4 列がすべて NULL なら今と同じ振り分けになる）。作業員削除のトリガーも残してよい（管理者の枠を外すだけ）。
-- =========================================================

-- ---------------------------------------------------------
-- 列と制約
-- ---------------------------------------------------------
ALTER TABLE public."Projects"
  ADD COLUMN IF NOT EXISTS site_manager_1_worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS site_manager_2_worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS site_manager_3_worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS site_manager_4_worker_id bigint REFERENCES public."Workers"(id) ON DELETE SET NULL;

COMMENT ON COLUMN public."Projects".site_manager_1_worker_id IS '現場管理者 1 番目（管理者の残業の承認者）';
COMMENT ON COLUMN public."Projects".site_manager_2_worker_id IS '現場管理者 2 番目（残業は 1 番目が承認）';
COMMENT ON COLUMN public."Projects".site_manager_3_worker_id IS '現場管理者 3 番目（残業は 1 番目が承認）';
COMMENT ON COLUMN public."Projects".site_manager_4_worker_id IS '現場管理者 4 番目（残業は 1 番目が承認）';

-- 配列の NULL でない要素がすべて違うか（CHECK 制約用）
CREATE OR REPLACE FUNCTION public._nonnull_all_distinct(p_ids bigint[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT count(x) = count(DISTINCT x) FROM unnest(p_ids) AS x;
$function$;

-- 上詰め: 2 番目以降に人がいるなら、それより上の枠は空けない
ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_site_managers_packed_check;
ALTER TABLE public."Projects" ADD CONSTRAINT projects_site_managers_packed_check
  CHECK (
    (site_manager_2_worker_id IS NULL OR site_manager_1_worker_id IS NOT NULL) AND
    (site_manager_3_worker_id IS NULL OR site_manager_2_worker_id IS NOT NULL) AND
    (site_manager_4_worker_id IS NULL OR site_manager_3_worker_id IS NOT NULL)
  );

-- 職長と管理者 4 枠は、すべて違う人（職長との兼任も、管理者どうしの重複も不可）
ALTER TABLE public."Projects" DROP CONSTRAINT IF EXISTS projects_site_managers_distinct_check;
ALTER TABLE public."Projects" ADD CONSTRAINT projects_site_managers_distinct_check
  CHECK (public._nonnull_all_distinct(ARRAY[
    foreman_worker_id, site_manager_1_worker_id, site_manager_2_worker_id,
    site_manager_3_worker_id, site_manager_4_worker_id
  ]::bigint[]));

-- 作業員を削除するときは、先に管理者の枠から外して上に詰め直す
-- （外部キーの ON DELETE SET NULL だけだと、1〜3 番目の人を消したときに上詰めの制約で削除が失敗するため）
CREATE OR REPLACE FUNCTION public._unset_site_manager_on_worker_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  v_ids bigint[];
BEGIN
  FOR r IN
    SELECT id, site_manager_1_worker_id AS m1, site_manager_2_worker_id AS m2,
           site_manager_3_worker_id AS m3, site_manager_4_worker_id AS m4
      FROM public."Projects"
     WHERE OLD.id IN (site_manager_1_worker_id, site_manager_2_worker_id,
                      site_manager_3_worker_id, site_manager_4_worker_id)
  LOOP
    SELECT COALESCE(array_agg(x ORDER BY ord), '{}') INTO v_ids
      FROM unnest(ARRAY[r.m1, r.m2, r.m3, r.m4]::bigint[]) WITH ORDINALITY AS t(x, ord)
     WHERE x IS NOT NULL AND x <> OLD.id;
    UPDATE public."Projects"
       SET site_manager_1_worker_id = v_ids[1],
           site_manager_2_worker_id = v_ids[2],
           site_manager_3_worker_id = v_ids[3],
           site_manager_4_worker_id = v_ids[4]
     WHERE id = r.id;
  END LOOP;
  RETURN OLD;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public._unset_site_manager_on_worker_delete() FROM anon, PUBLIC;

DROP TRIGGER IF EXISTS workers_unset_site_manager_before_delete ON public."Workers";
CREATE TRIGGER workers_unset_site_manager_before_delete
  BEFORE DELETE ON public."Workers"
  FOR EACH ROW EXECUTE FUNCTION public._unset_site_manager_on_worker_delete();

-- ---------------------------------------------------------
-- 判定の関数（is_declared_foreman には手を入れない）
-- ---------------------------------------------------------
-- 申請者名が、その現場の管理者 1〜4 番目のだれかか。申請（OvertimeApprovals）は worker_name しか持たないので名前で比べる
CREATE OR REPLACE FUNCTION public.is_site_manager_member(p_project_id bigint, p_worker_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public."Projects" p
      JOIN public."Workers" w
        ON w.id IN (p.site_manager_1_worker_id, p.site_manager_2_worker_id,
                    p.site_manager_3_worker_id, p.site_manager_4_worker_id)
     WHERE p.id = p_project_id
       AND btrim(w.name) = btrim(p_worker_name)
  );
$function$;

-- 申告された作業員（名前と ID の組）が、その現場の管理者 1 番目（管理者の残業の承認者）か
CREATE OR REPLACE FUNCTION public.is_site_manager_approver(p_project_id bigint, p_worker_id bigint, p_worker_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT public.is_declared_worker(p_worker_id, p_worker_name)
     AND EXISTS (
       SELECT 1 FROM public."Projects"
        WHERE id = p_project_id AND site_manager_1_worker_id = p_worker_id
     );
$function$;

-- ログイン中の作業員が管理者 1 番目の現場の id。作業員でなければ空配列（RLS 用）
CREATE OR REPLACE FUNCTION public.my_site_manager_approver_project_ids()
RETURNS bigint[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(array_agg(p.id), '{}')
    FROM public."Projects" p
   WHERE p.site_manager_1_worker_id IS NOT NULL
     AND p.site_manager_1_worker_id = public.current_worker_id();
$function$;

-- ログイン中の作業員が職長か管理者 1 番目の現場について、管理者 1〜4 番目を「現場ID:名前（btrim 済み）」で返す（RLS 用）。
-- ポリシーの中で (SELECT ...) で囲んで 1 回だけ評価させ、行ごとに Projects と Workers を JOIN しないようにする
CREATE OR REPLACE FUNCTION public.my_site_manager_member_keys()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(array_agg(p.id::text || ':' || btrim(w.name)), '{}')
    FROM public."Projects" p
    JOIN public."Workers" w
      ON w.id IN (p.site_manager_1_worker_id, p.site_manager_2_worker_id,
                  p.site_manager_3_worker_id, p.site_manager_4_worker_id)
   WHERE public.current_worker_id() IS NOT NULL
     AND public.current_worker_id() IN (p.foreman_worker_id, p.site_manager_1_worker_id)
     AND w.name IS NOT NULL;
$function$;

REVOKE EXECUTE ON FUNCTION public.my_site_manager_member_keys() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_site_manager_member_keys() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.is_site_manager_member(bigint, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_site_manager_member(bigint, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.is_site_manager_approver(bigint, bigint, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_site_manager_approver(bigint, bigint, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.my_site_manager_approver_project_ids() FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_site_manager_approver_project_ids() TO authenticated;

-- ---------------------------------------------------------
-- 承認（20261120030000 版の承認者の判定だけを変える）
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_overtime(
  p_id bigint,
  p_approver_name text,
  p_approver_worker_id bigint,
  p_expected_hours numeric DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_row public."OvertimeApprovals";
  v_worker_id bigint;
  v_worker text;
  v_approver text;
  v_is_manager_app boolean;
BEGIN
  -- 承認の間に申請が書き換わらないようロックする
  SELECT * INTO v_row FROM public."OvertimeApprovals" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '残業申請が見つかりません。' USING ERRCODE = 'P0002';
  END IF;
  SELECT e.worker_id, e.worker_name INTO v_worker_id, v_worker
    FROM public._effective_worker(p_approver_worker_id, p_approver_name) e;
  -- 申請者が現場管理者なら管理者 1 番目が、それ以外なら職長が承認する（振り分けは承認する時点の設定で決まる）
  v_is_manager_app := public.is_site_manager_member(v_row.project_id, v_row.worker_name);
  IF NOT (public.is_office_or_admin()
          OR (COALESCE(public.current_staff_role() = 'worker', false)
              AND ((v_is_manager_app
                    AND public.is_site_manager_approver(v_row.project_id, v_worker_id, v_worker))
                OR (NOT v_is_manager_app
                    AND public.is_declared_foreman(v_row.project_id, v_worker_id, v_worker))))) THEN
    IF v_is_manager_app THEN
      RAISE EXCEPTION '現場管理者の残業を承認できるのは、この現場の現場管理者（1 番目）のみです。' USING ERRCODE = '42501';
    END IF;
    RAISE EXCEPTION '残業を承認できるのはこの現場の職長のみです。' USING ERRCODE = '42501';
  END IF;
  IF v_row.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'この残業申請は承認待ちではありません。' USING ERRCODE = '22023';
  END IF;
  -- 作業員（承認者）は、一覧で見た値を必ず渡す（20261120010000 以降の画面）。渡さない旧画面からは承認しない。
  -- 更新日時は、申請の行に更新日時が無い（NULL）ときだけ省いてよい
  IF NOT public.is_office_or_admin()
     AND (p_expected_hours IS NULL OR (p_expected_updated_at IS NULL AND v_row.updated_at IS NOT NULL)) THEN
    RAISE EXCEPTION '画面が古いため承認できません。作業日報の画面を開き直して（再読み込みして）から承認してください。'
      USING ERRCODE = '22023';
  END IF;
  -- 画面で見た値と違えば承認しない
  IF (p_expected_hours IS NOT NULL AND v_row.requested_hours IS DISTINCT FROM p_expected_hours)
     OR (p_expected_updated_at IS NOT NULL AND v_row.updated_at IS DISTINCT FROM p_expected_updated_at) THEN
    RAISE EXCEPTION '申請の内容が変わりました（残業 %h）。一覧を読み込み直してから承認してください。', v_row.requested_hours
      USING ERRCODE = 'PT409';
  END IF;
  v_approver := public._approver_name(p_approver_name);

  UPDATE public."OvertimeApprovals"
     SET status = 'approved',
         approved_by = v_approver,
         approved_at = now(),
         approved_hours = requested_hours,
         -- 自分の申請を自分で承認したときは知らせる必要がないので、確認済みにしておく
         acknowledged_at = CASE WHEN btrim(worker_name) = btrim(v_approver) THEN now() ELSE NULL END,
         updated_at = now()
   WHERE id = p_id;
END;
$function$;

-- ---------------------------------------------------------
-- RLS: 作業員が読める残業申請（20261120020000 版に振り分けを足す）
-- 自分の申請／職長の現場の「管理者以外」の申請／管理者 1 番目の現場の「管理者」の申請
-- ---------------------------------------------------------
DROP POLICY IF EXISTS "overtime_approvals_select_worker" ON public."OvertimeApprovals";
CREATE POLICY "overtime_approvals_select_worker" ON public."OvertimeApprovals"
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_personal_worker())
    AND (
      btrim(worker_name) = (SELECT public.current_worker_name())
      OR (project_id = ANY ((SELECT public.my_foreman_project_ids())::bigint[])
          AND NOT ((project_id::text || ':' || btrim(worker_name)) = ANY ((SELECT public.my_site_manager_member_keys())::text[])))
      OR (project_id = ANY ((SELECT public.my_site_manager_approver_project_ids())::bigint[])
          AND (project_id::text || ':' || btrim(worker_name)) = ANY ((SELECT public.my_site_manager_member_keys())::text[]))
    )
  );

-- ---------------------------------------------------------
-- 作業員画面が読む現場のビュー（20261130000000 版の末尾に 4 列を足す）
-- ---------------------------------------------------------
CREATE OR REPLACE VIEW public.projects_directory AS
  SELECT id, created_at, name, short_name, status, "startDate", "endDate",
         foreman_worker_id, bar_color, display_order, "order", show_on_home,
         assignment_target_ninku, travel_minutes, work_start_allowed_time,
         site_manager_1_worker_id, site_manager_2_worker_id,
         site_manager_3_worker_id, site_manager_4_worker_id
    FROM public."Projects"
   WHERE public.is_staff() OR public.is_personal_worker();

REVOKE ALL ON public.projects_directory FROM anon, PUBLIC;
GRANT SELECT ON public.projects_directory TO authenticated;
