// How a reply's refusal at a usage limit reads (SDKRateLimitInfo). OpenAI shows apps no usage
// meter: a ChatGPT plan's limits only show when a request is refused, and the driver reports that
// as REJECTED.
import type { SDKRateLimitInfo } from '../agent/runtime'
import type { LimitSignal, WindowId } from '@shared/usage'

/** Seconds or milliseconds since the epoch, as milliseconds. */
const ms = (t: number | undefined) => (t === undefined || !Number.isFinite(t) ? null : t < 1e12 ? t * 1000 : t)

const WINDOW_OF: Record<NonNullable<SDKRateLimitInfo['rateLimitType']>, WindowId> = {
  five_hour: 'five_hour',
  seven_day: 'seven_day',
  seven_day_opus: 'seven_day_opus',
  seven_day_sonnet: 'seven_day_sonnet',
  seven_day_overage_included: 'seven_day',
  overage: 'overage'
}

/** A rate-limit event, as Tomo keeps it. `info` is the SDK's SDKRateLimitInfo. */
export const signalFrom = (info: unknown, now = Date.now()): LimitSignal | null => {
  const i = info as Partial<SDKRateLimitInfo> | null
  if (!i || (i.status !== 'allowed' && i.status !== 'allowed_warning' && i.status !== 'rejected')) return null
  // The utilization in these events is a fraction (the response header's 0.82); the meter's is 0-100.
  const u = typeof i.utilization === 'number' && Number.isFinite(i.utilization) ? (i.utilization <= 1.5 ? i.utilization * 100 : i.utilization) : null
  const window = i.rateLimitType ? (WINDOW_OF[i.rateLimitType] ?? i.rateLimitType) : null
  return {
    status: i.status,
    window,
    percent: u,
    resetsAt: ms(window === 'overage' ? (i.overageResetsAt ?? i.resetsAt) : i.resetsAt),
    usingOverage: i.isUsingOverage === true,
    overageStatus: i.overageStatus ?? null,
    at: now
  }
}

/** What a reply that failed on a rate limit, with no event saying more, is treated as. */
export const REJECTED: Pick<SDKRateLimitInfo, 'status'> = { status: 'rejected' }
