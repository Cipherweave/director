import type {
  RateLimitState,
  ProviderRateLimits,
  RateLimitWindow
} from '../shared/agent-usage/rate-limits/rate-limit-types'
import { limitsReader } from '../main/memory/map-limits'
import { computer } from '../main/memory/map-computer'
import { assess } from '../shared/agent-map/resources'
import type { Sample } from './shared'
type WindowData = { windowDurationMins?: number; usedPercent?: number; resetsAt?: number }
type EventData = {
  rate_limit_info?: { rateLimitType?: string; utilization?: number; resetsAt?: number }
  rateLimits?: { primary?: WindowData; secondary?: WindowData | null }
}
const reset = (value?: number) => (value ? (value < 1e12 ? value * 1000 : value) : null)
function windowData(w?: WindowData | null): RateLimitWindow | null {
  if (!w?.windowDurationMins || typeof w.usedPercent !== 'number') {
    return null
  }
  return {
    windowMinutes: w.windowDurationMins,
    usedPercent: w.usedPercent,
    resetsAt: reset(w.resetsAt),
    resetDescription: null
  }
}
const state: Partial<RateLimitState> = {}
export function observe(provider: 'claude' | 'codex', data: EventData) {
  const next: ProviderRateLimits = {
    provider,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
  if (provider === 'codex' && data.rateLimits) {
    next.session = windowData(data.rateLimits.primary)
    next.weekly = windowData(data.rateLimits.secondary)
    state.codex = next
  }
  const info = data.rate_limit_info
  if (provider === 'claude' && info) {
    const kind = info.rateLimitType ?? ''
    const minutes = kind === 'five_hour' ? 300 : kind.startsWith('seven_day') ? 10080 : 0
    const w = windowData({
      windowDurationMins: minutes,
      usedPercent: typeof info.utilization === 'number' ? info.utilization * 100 : undefined,
      resetsAt: info.resetsAt
    })
    if (!w) {
      return
    }
    Object.assign(next, state.claude, { updatedAt: Date.now() })
    if (kind.startsWith('seven_day_')) {
      const name = kind.slice(10).replaceAll('_', ' ')
      next.buckets = [...(next.buckets ?? []).filter((b) => b.name !== name), { ...w, name }]
    } else if (kind === 'seven_day') {
      next.weekly = w
    } else {
      next.session = w
    }
    state.claude = next
  }
}
const quotas = limitsReader()
const misses: Record<string, number> = { cpu: 0, disk: 0, memory: 0 }
let cached: Sample | undefined
let pending: Promise<Sample> | undefined
async function read() {
  const c = await computer()
  for (const k of ['cpu', 'disk', 'memory'] as const) {
    misses[k] = c[k] == null ? misses[k] + 1 : 0
  }
  c.cpu ??= cached?.cpu
  c.disk ??= cached?.disk
  c.memory ??= cached?.memory
  cached = { ...assess({ ...c, limits: quotas(state, c.at) }), miss: { ...misses } }
  return cached
}
export async function measure() {
  if (cached && Date.now() - cached.at < 1450) {
    return cached
  }
  pending ??= read().finally(() => {
    pending = undefined
  })
  return pending
}
