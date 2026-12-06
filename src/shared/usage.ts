// Account usage, as the main process reports it to the renderer (src/main/usage). Tomo sets no
// budgets of its own: it shows an API key's dollars, and pauses a reply at a limit until it resets.

/**
 * A usage window: 'five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet',
 * 'seven_day_oauth_apps', 'model:<name>' for a per-model weekly window the server names, or
 * 'overage' (extra usage).
 */
export type WindowId = string

/** A rate limit a reply hit (usage/sdk.ts signalFrom). */
export interface LimitSignal {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  window: WindowId | null
  percent: number | null
  resetsAt: number | null
  /** Work is running on extra usage now. */
  usingOverage: boolean
  overageStatus: 'allowed' | 'allowed_warning' | 'rejected' | null
  at: number
}

/** A reply paused at a limit, which continues by itself at `resumeAt`. */
export interface UsagePause {
  messageId: string
  sessionId: string
  window: WindowId | null
  resetsAt: number | null
  resumeAt: number
  createdAt: number
}

/** API-equivalent dollars of the replies run with an API key. */
export interface CostSummary {
  today: number
  week: number
  month: number
}

export interface UsageView {
  auth: 'login' | 'apiKey'
  pauses: UsagePause[]
  cost: CostSummary
}

export type UsageEvent =
  | { type: 'view'; view: UsageView }
  /** A paused reply continued by itself: a window showing its chat reloads it. */
  | { type: 'resumed'; sessionId: string; messageId: string; view: UsageView }

const LABELS: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'Weekly',
  seven_day_opus: 'Weekly Opus',
  seven_day_sonnet: 'Weekly Sonnet',
  seven_day_oauth_apps: 'Weekly apps',
  seven_day_overage_included: 'Weekly',
  overage: 'Extra usage'
}

const windowLabel = (id: WindowId) => (id.startsWith('model:') ? `Weekly ${id.slice(6)}` : (LABELS[id] ?? id))

/** "5-hour limit", "weekly limit": the window as a sentence names it. */
export const limitName = (id: WindowId | null) => {
  if (!id) return 'usage limit'
  if (id === 'overage') return 'extra usage limit'
  const label = windowLabel(id)
  return `${label === 'Weekly' ? 'weekly' : label} limit`
}

export const formatMoney = (amount: number, currency = 'USD') => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: amount !== 0 && Math.abs(amount) < 1 ? 3 : 2 }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** When something happens, as a person says it: "in 12 min", "at 4:30 PM", "tomorrow 9:00 AM", "Tue 9:00 AM". */
export const whenPhrase = (at: number, now = Date.now()) => {
  const mins = Math.round((at - now) / 60_000)
  if (mins <= 0) return 'now'
  if (mins < 60) return `in ${mins} min`
  const d = new Date(at)
  const n = new Date(now)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (sameDay(d, n)) return `at ${time}`
  const tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1)
  if (sameDay(d, tomorrow)) return `tomorrow ${time}`
  if (at - now < 6 * 86_400_000) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Thousands as "12.4k", millions as "1.2M". */
const count = (v: number) =>
  v < 1000 ? String(Math.round(v)) : v < 1_000_000 ? `${(v / 1000).toFixed(v < 100_000 ? 1 : 0).replace(/\.0$/, '')}k` : `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`

/** What a job's replies used: "12.4k tokens · $0.42" (API-equivalent dollars). */
export const jobUsageLine = (u: { tokens: number; cost: number }) => `${count(u.tokens)} tokens · ${formatMoney(u.cost)}`
