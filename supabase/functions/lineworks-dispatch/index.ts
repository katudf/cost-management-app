// 承認の LINE WORKS 通知を送る（設計: docs/specs/lineworks-approval-notifications.md §4.3）
//
// DB（pg_net）から呼ばれる。outbox に積んだとき＋5 分おきの送り直し。
// ログインは確かめない（verify_jwt = false）。代わりに、DB が付けるヘッダ x-dispatch-token を
// 表 lineworks_dispatch_token の値と比べ、合わなければ outbox に触らずに断る。
// リクエストの本文は使わず、DB の notification_outbox にすでに積まれた行を送るだけ。
// 同時に呼ばれても、行は claim_notification_outbox（FOR UPDATE SKIP LOCKED）で 1 回しか取り出さない。

import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "jsr:@supabase/supabase-js@2"
import { getAccessToken, loadConfig, sendTextMessage } from "../_shared/lineworks.ts"
import { dispatchOutbox, isValidDispatchToken, type DispatchStore, type OutboxRow } from "./handler.ts"

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

const trimmed = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null)

serve(async (req) => {
  if (req.method !== "POST") {
    return json({ error: "POST only" }, 405)
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
    if (!supabaseUrl || !serviceRoleKey) {
      console.error("SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set on the server.")
      return json({ error: "server misconfigured" }, 500)
    }
    const admin = createClient(supabaseUrl, serviceRoleKey)

    // DB からの呼び出しかを合言葉で確かめる
    const { data: tokenRow, error: tokenError } = await admin
      .from("lineworks_dispatch_token")
      .select("token")
      .eq("id", 1)
      .maybeSingle()
    if (tokenError) throw tokenError
    if (!isValidDispatchToken(req.headers.get("x-dispatch-token"), tokenRow?.token)) {
      return json({ error: "unauthorized" }, 401)
    }

    const store: DispatchStore = {
      async claim(limit) {
        const { data, error } = await admin.rpc("claim_notification_outbox", { p_limit: limit })
        if (error) throw error
        return (data ?? []) as OutboxRow[]
      },

      async loadSettings() {
        const { data, error } = await admin
          .from("system_settings")
          .select("lineworks_enabled, lineworks_worker_app_url, lineworks_admin_app_url")
          .eq("id", 1)
          .maybeSingle()
        if (error) throw error
        return {
          enabled: !!data?.lineworks_enabled,
          workerAppUrl: data?.lineworks_worker_app_url ?? null,
          adminAppUrl: data?.lineworks_admin_app_url ?? null,
        }
      },

      async resolveRecipients(workerIds, staffIds) {
        const workers = new Map<number, string>()
        const staff = new Map<number, string>()

        if (workerIds.length > 0) {
          const { data, error } = await admin
            .from("Workers")
            .select("id, lineworks_user_id")
            .in("id", workerIds)
            .is("resignation_date", null)
          if (error) throw error
          for (const w of data ?? []) {
            const id = trimmed(w.lineworks_user_id)
            if (id) workers.set(w.id, id)
          }
        }

        if (staffIds.length > 0) {
          const { data, error } = await admin
            .from("office_staff")
            .select("id, lineworks_user_id, auth_user_id")
            .in("id", staffIds)
          if (error) throw error

          // 担当者に ID が無ければ、同じログインに紐づく作業員の ID を使う（Q1）
          const needFallback = (data ?? []).filter((s) => !trimmed(s.lineworks_user_id) && s.auth_user_id)
          const workerIdByAuth = new Map<string, string>()
          if (needFallback.length > 0) {
            const { data: linked, error: linkedError } = await admin
              .from("Workers")
              .select("auth_user_id, lineworks_user_id")
              .in("auth_user_id", needFallback.map((s) => s.auth_user_id))
              .is("resignation_date", null)
            if (linkedError) throw linkedError
            for (const w of linked ?? []) {
              const id = trimmed(w.lineworks_user_id)
              if (id && w.auth_user_id) workerIdByAuth.set(w.auth_user_id, id)
            }
          }

          for (const s of data ?? []) {
            const id = trimmed(s.lineworks_user_id) ?? (s.auth_user_id ? workerIdByAuth.get(s.auth_user_id) : undefined)
            if (id) staff.set(s.id, id)
          }
        }

        return { workers, staff }
      },

      async mark(ids, status, error) {
        if (ids.length === 0) return
        const patch: Record<string, unknown> = { status, last_error: error ?? null }
        if (status === "sent") patch.sent_at = new Date().toISOString()
        const { error: updateError } = await admin.from("notification_outbox").update(patch).in("id", ids)
        if (updateError) throw updateError
      },
    }

    const result = await dispatchOutbox(store, async () => {
      const config = loadConfig()
      const token = await getAccessToken(config)
      return (userId, text) => sendTextMessage(config, token, userId, text)
    })

    if (result.failed > 0) {
      console.error("lineworks-dispatch: some notifications failed", result)
    }
    return json(result)
  } catch (error: any) {
    console.error("Error in lineworks-dispatch function:", error)
    return json({ error: error?.message || "dispatch failed" }, 500)
  }
})
