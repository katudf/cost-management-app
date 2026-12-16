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

export interface MessageChunk {
  text: string
  /** この 1 通に入れた outbox の行 */
  ids: number[]
}

/**
 * 1 人宛ての本文をまとめる。1000 文字を超えるときは複数通に分ける。
 * URL があれば各通の最後に付ける。1 件で上限を超える本文は切り詰める。
 * 1 通ごとにどの行を入れたかを返す（途中の通で失敗したとき、送れた行だけを送信済みにするため）。
 */
export function composeChunks(rows: { id: number; message: string }[], url: string | null): MessageChunk[] {
  const footer = url ? `\n\n${url}` : ''
  const limit = MAX_TEXT_LENGTH - footer.length
  const separator = '\n\n'
  const chunks: MessageChunk[] = []
  let current: MessageChunk | null = null
  for (const row of rows) {
    const msg = row.message.length > limit ? row.message.slice(0, limit - 1) + '…' : row.message
    if (!current) {
      current = { text: msg, ids: [row.id] }
    } else if (current.text.length + separator.length + msg.length <= limit) {
      current.text += separator + msg
      current.ids.push(row.id)
    } else {
      chunks.push(current)
      current = { text: msg, ids: [row.id] }
    }
  }
  if (current) chunks.push(current)
  return chunks.map((c) => ({ text: c.text + footer, ids: c.ids }))
}

/** 本文だけを返す composeChunks */
export function composeMessages(messages: string[], url: string | null): string[] {
  return composeChunks(messages.map((message, id) => ({ id, message })), url).map((c) => c.text)
}

/**
 * 呼び出しの合言葉（ヘッダ x-dispatch-token）が DB の値と同じか。長さが同じなら比べる時間を一定にする。
 */
export function isValidDispatchToken(given: string | null, expected: string | null | undefined): boolean {
  if (!given || !expected || given.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

const cleanUrl = (url: string | null) => (url && url.trim() ? url.trim() : null)

/**
 * 管理者画面の URL（見積を開く ?tab=estimate）の tab と sub を替える。URL として読めなければ、管理者画面の URL をそのまま使う。
 */
function adminTabUrl(adminAppUrl: string | null, tab: string, sub: string): string | null {
  const base = cleanUrl(adminAppUrl)
  if (!base) return null
  try {
    const u = new URL(base)
    u.searchParams.set('tab', tab)
    u.searchParams.set('sub', sub)
    return u.toString()
  } catch {
    return base
  }
}

/** 資格の期限の通知（kind = cert_expiry）に付ける URL: 設定 → 資格管理 */
export function certExpiryUrl(adminAppUrl: string | null): string | null {
  return adminTabUrl(adminAppUrl, 'settings', 'certs')
}

/** 有給の通知（kind = paid_leave_*）を担当者に送るときの URL: 従業員 → 有給 */
export function paidLeaveUrl(adminAppUrl: string | null): string | null {
  return adminTabUrl(adminAppUrl, 'workers', 'paid_leave')
}

/** 1 行に付ける URL。作業員宛ては作業員画面、担当者宛ては管理者画面（資格の期限は資格管理、有給は従業員 → 有給を開く） */
export function urlForRow(row: Pick<OutboxRow, 'kind' | 'recipient_type'>, settings: DispatchSettings): string | null {
  if (row.recipient_type === 'worker') return cleanUrl(settings.workerAppUrl)
  if (row.kind === 'cert_expiry') return certExpiryUrl(settings.adminAppUrl)
  if (row.kind.startsWith('paid_leave_')) return paidLeaveUrl(settings.adminAppUrl)
  return cleanUrl(settings.adminAppUrl)
}

export interface DispatchResult {
  claimed: number
  sent: number
  failed: number
  noRecipient: number
  disabled: number
}

/** 1 回の呼び出しで取り出しを繰り返す上限。残りは 5 分おきの送り直しで拾う */
export const MAX_CLAIM_ROUNDS = 5

/**
 * 取り出した件数が limit と同じなら、まだ残っているとみて続けて取り出す（最大 MAX_CLAIM_ROUNDS 回）。
 * 200 件を超えて積まれたときに、残りを 5 分おきの送り直しまで待たせないため。
 */
export async function dispatchOutbox(
  store: DispatchStore,
  getSender: () => Promise<SendText>,
  limit = 200,
): Promise<DispatchResult> {
  const total: DispatchResult = { claimed: 0, sent: 0, failed: 0, noRecipient: 0, disabled: 0 }
  let sender: Promise<SendText> | null = null
  const getSenderOnce = () => (sender ??= getSender())
  for (let round = 0; round < MAX_CLAIM_ROUNDS; round++) {
    const r = await dispatchBatch(store, getSenderOnce, limit)
    for (const k of Object.keys(total) as (keyof DispatchResult)[]) total[k] += r[k]
    if (r.claimed < limit) break
  }
  return total
}

async function dispatchBatch(
  store: DispatchStore,
  getSender: () => Promise<SendText>,
  limit: number,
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

  // 宛先ごと・付ける URL ごとにまとめる（行の順番＝起きた順のまま）。
  // URL が違う通知（見積と資格の期限）は別の通にして、それぞれの画面を開く URL を付ける
  const groups = new Map<string, { userId: string; url: string | null; rows: OutboxRow[] }>()
  const noRecipient: number[] = []
  for (const row of rows) {
    const userId = (row.recipient_type === 'worker' ? workers : staff).get(row.recipient_id)
    if (!userId) {
      noRecipient.push(row.id)
      continue
    }
    const url = urlForRow(row, settings)
    const key = `${row.recipient_type}:${row.recipient_id}:${url ?? ''}`
    const group = groups.get(key) ?? { userId, url, rows: [] }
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

  // 1 通送るたびに、その通に入れた行だけを送信済みにする。途中の通で失敗したら、送れていない行だけを失敗にする
  // （送り直しで、届いた通をもう一度送らないため）
  for (const group of groups.values()) {
    const chunks = composeChunks(group.rows, group.url)
    for (let i = 0; i < chunks.length; i++) {
      try {
        await send(group.userId, chunks[i].text)
      } catch (e) {
        const rest = chunks.slice(i).flatMap((c) => c.ids)
        await markSafely(store, rest, 'failed', errorMessage(e))
        result.failed += rest.length
        break
      }
      await markSafely(store, chunks[i].ids, 'sent')
      result.sent += chunks[i].ids.length
    }
  }
  return result
}

/**
 * 結果の書き戻しに失敗しても、ほかの宛先への送信は続ける。
 * 書き戻せなかった行は sending のまま残り、10 分後に送り直しの対象になる（そのときは重複して届く）ので、ログに残す。
 */
async function markSafely(
  store: DispatchStore,
  ids: number[],
  status: 'sent' | 'failed',
  error?: string,
): Promise<void> {
  try {
    await store.mark(ids, status, error)
  } catch (e) {
    console.error(`lineworks-dispatch: could not mark outbox rows ${ids.join(',')} as ${status}:`, errorMessage(e))
  }
}

function errorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg.slice(0, 500) || '不明なエラー'
}
