import { noteMemory } from './stall-watch'
import { readFile } from 'node:fs/promises'
import { writeLatest } from './file-writer'
import { appBusy } from './app-load'
import { join } from 'node:path'
import { root } from './runtime'
import { FRESH, readSizes } from './room'
import { rooms } from './room-state'
export { rooms, observedWork } from './room-state'
import type { Hook } from './program-events'
import { footprint } from './footprint'
import type {
  RateLimitState,
  ProviderRateLimits,
  RateLimitWindow
} from '../shared/agent-usage/rate-limits/rate-limit-types'
import { limitsReader } from '../main/memory/map-limits'
import { heavySteps } from '../main/memory/heavy-steps'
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
/** When a limit message came that no check has answered yet; 0 = none. */
let doubted = 0
export const doubtClaude = () => {
  doubted = Date.now()
}
/** `began`: a status line may have brought a newer, higher number while this slow answer was on its way. */
export function setClaudeWindows(
  buckets: (RateLimitWindow & { name: string })[],
  began = Date.now()
) {
  buckets = buckets.map((b) => {
    const now = state.claude?.buckets?.find(
      (o) =>
        o.name === b.name &&
        o.windowMinutes === b.windowMinutes &&
        (o.observedAt ?? 0) > began &&
        // The window started again meanwhile, or it is the same one and was used further.
        ((o.resetsAt ?? 0) - (b.resetsAt ?? 0) >= 600000 ||
          (o.usedPercent > b.usedPercent &&
            Math.abs((o.resetsAt ?? 0) - (b.resetsAt ?? 0)) < 600000))
    )
    return now ?? { ...b, observedAt: b.observedAt ?? Date.now() }
  })
  if (began >= doubted) {
    doubted = 0
  }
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
type Status = Partial<
  Record<'five_hour' | 'seven_day', { used_percentage: number; resets_at: number }>
>
/** When the oldest number on the screen came in. */
export const claudeSeenAt = () =>
  Math.min(...(state.claude?.buckets ?? []).map((b) => b.observedAt ?? 0), Infinity)
/** Claude's own numbers that arrive with each session's status line. Same window: only up. Older window: ignored. */
export function observeStatusLimits(status: Status = {}, now = Date.now()) {
  const buckets = [...(state.claude?.buckets ?? [])]
  let changed = false
  for (const [key, minutes] of [
    ['five_hour', 300],
    ['seven_day', 10080]
  ] as const) {
    const w = status[key]
    if (!w || !(w.used_percentage >= 0 && w.used_percentage <= 100) || !(w.resets_at > 0)) {
      continue
    }
    const resetsAt = w.resets_at * 1000
    const i = buckets.findIndex((b) => b.windowMinutes === minutes && !b.name)
    const old = buckets[i]
    const same = old?.resetsAt != null && Math.abs(old.resetsAt - resetsAt) < 600000
    if (old?.resetsAt != null && !same && resetsAt < old.resetsAt) {
      continue
    }
    const next = same
      ? { ...old, usedPercent: Math.max(old.usedPercent, w.used_percentage), observedAt: now }
      : {
          windowMinutes: minutes,
          usedPercent: w.used_percentage,
          resetsAt,
          resetDescription: null,
          observedAt: now,
          name: ''
        }
    buckets.splice(i === -1 ? buckets.length : i, i === -1 ? 0 : 1, next)
    changed = true
  }
  if (changed) {
    state.claude = {
      provider: 'claude',
      session: null,
      weekly: null,
      status: 'ok',
      error: null,
      ...state.claude,
      buckets,
      updatedAt: now
    }
  }
  return changed
}
export function snapshot(agent: 'claude' | 'codex') {
  return state[agent] ?? undefined
}
export function restoreLimits(agent: 'claude' | 'codex', data?: ProviderRateLimits) {
  state[agent] = data ?? null
}
export function currentLimits() {
  return quotas(state, Date.now(), rooms.rules.keep, doubted > 0)
}

let loaded = false
const sizesFile = () => join(root, 'agent-sizes.json')
async function loadSizes() {
  if (!loaded) {
    loaded = true
    try {
      rooms.sizes = readSizes(await readFile(sizesFile(), 'utf8'))
    } catch {
      /* Nothing measured on this computer yet. */
    }
  }
}
function available(sample: Sample): Sample {
  const current = { ...sample, limits: currentLimits(), appBusy: appBusy() }
  return { ...current, ...assess(current, rooms.need({}, Date.now())) }
}
const quotas = limitsReader()
const misses: Record<string, number> = { cpu: 0, disk: 0, memory: 0 }
let cached: Sample | undefined
let pending: Promise<Sample> | undefined
let requestedAt: number | undefined
export function startReading() {
  const reading = measure().catch(() => undefined)
  const left = Math.max(0, 3000 - (Date.now() - (requestedAt ?? Date.now())))
  return Promise.race([reading, new Promise<undefined>((resolve) => setTimeout(resolve, left))])
}
/** A test of the app says itself how full the computer is; nobody else sets this. */
async function stand(c: Awaited<ReturnType<typeof computer>>) {
  const file = process.env.APP_TEST_COMPUTER
  try {
    return file ? { ...c, ...JSON.parse(await readFile(file, 'utf8')) } : c
  } catch {
    return c
  }
}
let windowsAt = 0
async function read() {
  await loadSizes()
  const c: Awaited<ReturnType<typeof computer>> = await stand(await computer())
  if (c.memory) {
    requestedAt = undefined
  }
  if (rooms.reading(c.at, c.agents, c.cpu)) {
    void writeLatest(sizesFile(), JSON.stringify(rooms.sizes)).catch(() => {})
  }
  for (const k of ['cpu', 'disk', 'memory'] as const) {
    misses[k] = c[k] == null ? misses[k] + 1 : 0
  }
  rooms.heavy = heavySteps(c.at)
  noteMemory(c.wsl?.free, c.at)
  c.memoryAt = c.memory ? c.at : cached?.memoryAt
  if (c.windows) {
    windowsAt = c.at
  } else if (windowsAt && c.at - windowsAt < 300000) {
    c.windows = c.at - windowsAt <= FRESH ? cached?.windows : undefined
    c.memoryAt = Math.min(c.memoryAt ?? windowsAt, windowsAt)
  }
  if (!c.memory && c.at - (c.memoryAt ?? 0) <= FRESH) {
    c.memory = cached?.memory
  }
  cached = {
    diskChange: footprint(c.at),
    ...assess({ ...c, limits: quotas(state, c.at) }, rooms.need({}, c.at)),
    miss: { ...misses }
  }
  return cached
}
export async function measure() {
  if (cached && Date.now() - cached.at < 1450) {
    return available(cached)
  }
  if (!pending) {
    requestedAt ??= Date.now()
  }
  pending ??= read().finally(() => {
    pending = undefined
  })
  return pending.then(available)
}
/** How full the conversation is, from Claude's status line. */
export function statusContext(
  agent: 'claude' | 'codex',
  f: Hook,
  receive: (e: { context: number }) => void
) {
  // The same line brings Claude's own limits.
  if (agent === 'claude') {
    observeStatusLimits(f.rate_limits)
  }
  const part = f.context
  if (agent === 'claude' && part != null && Number.isFinite(part) && part >= 0 && part <= 100) {
    receive({ context: Math.round(part) })
  }
}
