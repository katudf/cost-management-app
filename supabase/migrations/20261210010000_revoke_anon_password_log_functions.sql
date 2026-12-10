-- パスワード変更履歴の3関数から、anon（未認証）の EXECUTE を外す。
--
-- 20261026100000_password_change_logs.sql などは `REVOKE ALL ... FROM public` だけで、
-- Supabase の既定権限で anon に直接付いた EXECUTE が残っていた（2026-12-10 に本番で確認）。
-- どの関数も本体の先頭で auth.uid() / is_system_admin() を確かめるので実害はないが、
-- 多重防御として外す（scripts/anon-forbidden-rpcs.json と CI の check:anon-revokes で今後も確かめる）。
-- authenticated の EXECUTE はそのまま（ログインした本人が呼ぶ）。

REVOKE EXECUTE ON FUNCTION public.log_password_change(text) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.mark_password_change_logs_read(timestamptz) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.count_unread_password_change_logs() FROM anon, PUBLIC;
