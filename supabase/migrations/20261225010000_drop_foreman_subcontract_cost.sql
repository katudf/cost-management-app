-- 職長向けの協力業者費の RPC をやめる（docs/roadmap.md P2-3）
--   作業員画面は金額を出さなくなり（工数差異・残り人工に変更）、この関数を呼ぶ画面は無い。
--   職長は合計と人数から単価を逆算できたため、関数ごと消して読めなくする。
--   事務・管理者の集計は get_project_cost_summaries（20261225000000）が返す。
--   新しい作業員画面を公開してから適用する（古い画面では、予測粗利が「表示できません」になるだけで日報の入力・送信は動く）。

DROP FUNCTION IF EXISTS public.get_project_subcontract_cost(bigint, bigint, text);

NOTIFY pgrst, 'reload schema';
