import { footprint } from './footprint'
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
  rateLimits?: { primary?: WindowData | null; secondary?: WindowData | null }
  rateLimitsByLimitId?: Record<
    string,
    { primary?: WindowData | null; secondary?: WindowData | null; limitName?: string }
  >
}
const reset = (value?: number) => (value ? (value < 1e12 ? value * 1000 : value) : null)
function windowData(w?: WindowData | null): RateLimitWindow | null {
  if (
    !w?.windowDurationMins ||
    typeof w.usedPercent !== 'number' ||
    !Number.isFinite(w.usedPercent) ||
    w.usedPercent < 0 ||
    w.usedPercent > 100
  ) {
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
  if (provider === 'codex' && (data.rateLimits || data.rateLimitsByLimitId)) {
    const groups = data.rateLimitsByLimitId ?? {}
    const primary = groups.codex ?? data.rateLimits
    next.session = windowData(primary?.primary)
    next.weekly = windowData(primary?.secondary)
    next.buckets = []
    for (const [key, value] of Object.entries(groups)) {
      if (key === 'codex') {
        continue
      }
      for (const item of [value.primary, value.secondary]) {
        const w = windowData(item)
        if (w) {
          next.buckets.push({ ...w, name: value.limitName || key })
        }
      }
    }
    if (!next.session && !next.weekly && !next.buckets.length) {
      return false
    }
    state.codex = next
    return true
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
    if (
      state.claude?.buckets?.some((b) => b.resetDescription) &&
      Date.now() - state.claude.updatedAt < 300000
    ) {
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
export function setClaudeWindows(buckets: (RateLimitWindow & { name: string })[]) {
  state.claude = {
    provider: 'claude',
    session: null,
    weekly: null,
    buckets,
    status: 'ok',
    updatedAt: Date.now(),
    error: null
  }
}
export function snapshot(agent: 'claude' | 'codex') {
  return state[agent] ?? undefined
}
export function restoreLimits(agent: 'claude' | 'codex', data?: ProviderRateLimits) {
  state[agent] = data ?? null
}
export function currentLimits() {
  return quotas(state, Date.now())
}

export const observedWork = new Set<string>()
function available(sample: Sample) {
  const room = Math.max(0, sample.room - observedWork.size)
  return {
    ...sample,
    room,
    summary: `Room for ${room} more ${room === 1 ? 'agent' : 'agents'} · ${sample.reason}`
  }
}
const quotas = limitsReader()
const misses: Record<string, number> = { cpu: 0, disk: 0, memory: 0 }
let cached: Sample | undefined
let pending: Promise<Sample> | undefined
let requestedAt: number | undefined
export function startReading() {
  const reading = measure().catch(() => undefined)
  if (cached && Date.now() - cached.at < 12000) {
    return Promise.resolve(available(cached))
  }
  const left = Math.max(0, 3000 - (Date.now() - (requestedAt ?? Date.now())))
  return Promise.race([reading, new Promise<undefined>((resolve) => setTimeout(resolve, left))])
}
async function read() {
  const c = await computer()
  if (c.memory) {
    requestedAt = undefined
  }
  for (const k of ['cpu', 'disk', 'memory'] as const) {
    misses[k] = c[k] == null ? misses[k] + 1 : 0
  }
  c.cpu ??= cached?.cpu
  c.disk ??= cached?.disk
  c.memory ??= cached?.memory
  cached = {
    diskChange: footprint(c.at),
    ...assess({ ...c, limits: quotas(state, c.at) }),
    miss: { ...misses }
  }
  return cached
}
export async function measure() {
  if (cached && Date.now() - cached.at < 1450) {
    return available({ ...cached, limits: currentLimits() })
  }
  if (!pending) {
    requestedAt ??= Date.now()
  }
  pending ??= read().finally(() => {
    pending = undefined
  })
  return pending.then(available)
}
