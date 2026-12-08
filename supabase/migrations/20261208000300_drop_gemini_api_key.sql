-- 2026-12-08 弱点洗い出しの最優先対応: 使われていない system_settings.gemini_api_key 列を消す（キーは Edge Function の Secrets で管理）

-- ---------------------------------------------------------
-- D. 旧 Gemini API キーの列（2026-12-08 時点で本番は空。どこからも読まれていない）
-- ---------------------------------------------------------
ALTER TABLE public.system_settings DROP COLUMN IF EXISTS gemini_api_key;

NOTIFY pgrst, 'reload schema';
