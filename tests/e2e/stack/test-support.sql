-- E2E テスト用 DB だけに入れるもの（docs/e2e.md）。本番には無い。
-- baseline.sql は構造だけなので、固定の設定行と、テストの前に初期データへ戻す関数をここで足す。

INSERT INTO public.system_settings (id) VALUES (1) ON CONFLICT DO NOTHING;
INSERT INTO public.cost_settings (id, hourly_wage) VALUES (1, 4000) ON CONFLICT DO NOTHING;

-- ログインできるテスト用の利用者を作り、Auth の ID を返す。パスワードは全員同じ（tests/e2e/helpers.ts と合わせる）
CREATE FUNCTION public._e2e_create_user(p_login_id text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_email text := p_login_id || '@login.invalid';
BEGIN
  INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  VALUES ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
          crypt('e2e-password', gen_salt('bf', 4)), now(),
          '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
  INSERT INTO auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  VALUES (gen_random_uuid(), v_id, v_id::text, 'email',
          jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true), now(), now(), now());
  RETURN v_id;
END;
$$;

-- 全部の表を空にして、初期データを入れ直す。番号（id）は毎回 1 から振り直す
CREATE FUNCTION public.e2e_reset() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_tables text;
BEGIN
  PERFORM set_config('app.bypass_worker_protect_trigger', 'on', true);
  PERFORM set_config('app.bypass_staff_protect_trigger', 'on', true);
  PERFORM set_config('app.estimates_save_rpc', '1', true); -- 見積を承認待ちにするため

  SELECT string_agg(format('public.%I', tablename), ', ') INTO v_tables
    FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('system_settings', 'cost_settings');
  EXECUTE 'TRUNCATE ' || v_tables || ' RESTART IDENTITY CASCADE';
  DELETE FROM auth.users WHERE true;

  UPDATE system_settings SET company_name = 'テスト塗装', lineworks_enabled = false, early_rule_start_date = '2026-12-01' WHERE id = 1;
  UPDATE cost_settings SET hourly_wage = 4000, estimate_ninku_price = NULL WHERE id = 1;

  -- 担当者: 1 = 管理者（承認者）、2 = 事務
  INSERT INTO office_staff (name, role, is_approver, auth_user_id) VALUES
    ('管理 一郎', 'admin', true, _e2e_create_user('e2e-admin'));
  INSERT INTO office_staff (name, role, is_approver, auth_user_id) VALUES
    ('事務 花子', 'office', false, _e2e_create_user('e2e-office'));
  -- 3 = システム管理者（エラーの記録の一覧を見られる）
  INSERT INTO office_staff (name, role, is_approver, auth_user_id) VALUES
    ('保守 四郎', 'system_admin', false, _e2e_create_user('e2e-sysadmin'));

  -- 作業員: 1 = 職長、2 = 一般の作業員
  INSERT INTO "Workers" (name, worker_type, display_order, auth_user_id) VALUES
    ('職長 次郎', '作業員', 1, _e2e_create_user('e2e-foreman'));
  INSERT INTO "Workers" (name, worker_type, display_order, auth_user_id) VALUES
    ('作業 三郎', '作業員', 2, _e2e_create_user('e2e-worker'));

  INSERT INTO "Customers" (name) VALUES ('テスト商事');
  -- 現場: 1 = 施工中（職長は次郎）、2 = 施工中（職長なし）
  INSERT INTO "Projects" (name, status, "order", "customerId", foreman_worker_id, contract_amount) VALUES
    ('テスト橋梁塗替工事', '施工中', 1, 1, 1, 2000000);
  INSERT INTO "Projects" (name, status, "order", "customerId") VALUES
    ('テスト倉庫外壁工事', '施工中', 2, 1);
  INSERT INTO "ProjectTasks" ("projectId", name, "order", target_hours, estimated_amount, progress_percentage) VALUES
    (1, '下地処理', 1, 75, 300000, 0), (1, '上塗り', 2, 150, 600000, 0), (2, '外壁洗浄', 1, 40, 160000, 0);

  -- 承認待ちの見積（承認者は管理者）
  INSERT INTO estimates (estimate_number, customer_id, title, status, staff_id, approver_staff_id, tax_rate, net_calc_type, total_with_tax)
    VALUES ('261201-0001-001', 1, 'テスト見積', 'draft', 2, 1, 0.1, 'perc', 110000);
  INSERT INTO estimate_sheets (estimate_id, sort_order) VALUES (1, 1);
  INSERT INTO estimate_items (estimate_id, sheet_id, sort_order, item_type, name, quantity, unit, unit_price, amount)
    SELECT 1, id, 1, 'item', '外壁塗装', 100, 'm2', 1000, 100000 FROM estimate_sheets WHERE estimate_id = 1;
  UPDATE estimates SET status = 'pending' WHERE id = 1; -- 下書きでしか作れない
END;
$$;

REVOKE EXECUTE ON FUNCTION public._e2e_create_user(text) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.e2e_reset() FROM anon, authenticated, PUBLIC;
GRANT EXECUTE ON FUNCTION public.e2e_reset() TO service_role;
