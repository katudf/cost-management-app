// 承認の LINE WORKS 通知の送信処理（設計: docs/specs/lineworks-approval-notifications.md §4.3）
//
// notification_outbox から送る行を取り出し（claim_notification_outbox）、宛先ごとに 1 通にまとめて送る。
// 結果は行ごとに sent / failed / no_recipient / disabled で書き戻す。
// DB 接続と LINE WORKS への送信は引数で受け取る（テストで差し替えるため）。

export interface OutboxRow {
  id: number
  kind: string
  recipient_type: 'worker' | 'staff'
  recipient_id: number
  message: string
  attempts: number
}

export interface DispatchSettings {
  enabled: boolean
  workerAppUrl: string | null
  adminAppUrl: string | null
}

export interface DispatchStore {
  claim(limit: number): Promise<OutboxRow[]>
  loadSettings(): Promise<DispatchSettings>
  /** 宛先ごとの LINE WORKS ID。見つからない宛先はキーを入れない */
  resolveRecipients(workerIds: number[], staffIds: number[]): Promise<{
    workers: Map<number, string>
    staff: Map<number, string>
  }>
  mark(ids: number[], status: 'sent' | 'failed' | 'no_recipient' | 'disabled', error?: string): Promise<void>
}

export type SendText = (userId: string, text: string) => Promise<void>

/** LINE WORKS のテキスト上限 */
export const MAX_TEXT_LENGTH = 1000

/**
 * 1 人宛ての本文をまとめる。1000 文字を超えるときは複数通に分ける。
 * URL があれば各通の最後に付ける。1 件で上限を超える本文は切り詰める。
 */
export function composeMessages(messages: string[], url: string | null): string[] {
  const footer = url ? `\n\n${url}` : ''
  const limit = MAX_TEXT_LENGTH - footer.length
  const separator = '\n\n'
  const chunks: string[] = []
  let current = ''
  for (const raw of messages) {
    const msg = raw.length > limit ? raw.slice(0, limit - 1) + '…' : raw
    if (!current) {
      current = msg
    } else if (current.length + separator.length + msg.length <= limit) {
      current += separator + msg
    } else {
      chunks.push(current)
      current = msg
    }
  }
  if (current) chunks.push(current)
  return chunks.map((c) => c + footer)
}

const cleanUrl = (url: string | null) => (url && url.trim() ? url.trim() : null)

export interface DispatchResult {
  claimed: number
  sent: number
  failed: number
  noRecipient: number
  disabled: number
}

export async function dispatchOutbox(
  store: DispatchStore,
  getSender: () => Promise<SendText>,
  limit = 200,
): Promise<DispatchResult> {
  const result: DispatchResult = { claimed: 0, sent: 0, failed: 0, noRecipient: 0, disabled: 0 }
  const rows = await store.claim(limit)
  result.claimed = rows.length
  if (rows.length === 0) return result

  const settings = await store.loadSettings()
  if (!settings.enabled) {
    await store.mark(rows.map((r) => r.id), 'disabled')
    result.disabled = rows.length
    return result
  }

  const unique = (xs: number[]) => [...new Set(xs)]
  const { workers, staff } = await store.resolveRecipients(
    unique(rows.filter((r) => r.recipient_type === 'worker').map((r) => r.recipient_id)),
    unique(rows.filter((r) => r.recipient_type === 'staff').map((r) => r.recipient_id)),
  )

  // 宛先ごとにまとめる（行の順番＝起きた順のまま）
  const groups = new Map<string, { userId: string; url: string | null; rows: OutboxRow[] }>()
  const noRecipient: number[] = []
  for (const row of rows) {
    const userId = (row.recipient_type === 'worker' ? workers : staff).get(row.recipient_id)
    if (!userId) {
      noRecipient.push(row.id)
      continue
    }
    const key = `${row.recipient_type}:${row.recipient_id}`
    const group = groups.get(key) ?? {
      userId,
      url: cleanUrl(row.recipient_type === 'worker' ? settings.workerAppUrl : settings.adminAppUrl),
      rows: [],
    }
    group.rows.push(row)
    groups.set(key, group)
  }
  if (noRecipient.length > 0) {
    await store.mark(noRecipient, 'no_recipient')
    result.noRecipient = noRecipient.length
  }
  if (groups.size === 0) return result

  // 認証情報が無いなど、送る前に失敗したら全部を失敗にする（あとで送り直す）
  let send: SendText
  try {
    send = await getSender()
  } catch (e) {
    const ids = [...groups.values()].flatMap((g) => g.rows.map((r) => r.id))
    await store.mark(ids, 'failed', errorMessage(e))
    result.failed = ids.length
    return result
  }

  for (const group of groups.values()) {
    const ids = group.rows.map((r) => r.id)
    try {
      for (const text of composeMessages(group.rows.map((r) => r.message), group.url)) {
        await send(group.userId, text)
      }
      await store.mark(ids, 'sent')
      result.sent += ids.length
    } catch (e) {
      await store.mark(ids, 'failed', errorMessage(e))
      result.failed += ids.length
    }
  }
  return result
}

function errorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.slice(0, 500) || '不明なエラー'
}
