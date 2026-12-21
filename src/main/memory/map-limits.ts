import type {
  ProviderRateLimits,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { Limit } from '../../shared/agent-map/resources'
export function duration(m: number) {
  if (m === 10080) {
    return 'This week'
  }
  if (m === 43200) {
    return 'This month'
  }
  if (m === 1440) {
    return 'Today'
  }
  return m % 1440 === 0 ? `${m / 1440} days` : m % 60 === 0 ? `${m / 60} hours` : `${m} min`
}
type Point = { at: number; left: number }
export function limitsReader() {
  const series = new Map<string, Point[]>()
  return (state: Partial<RateLimitState>, now: number) => {
    const result: Limit[] = []
    const used = new Set<string>()
    const active = new Set<string>()
    function add(p: ProviderRateLimits | null | undefined, id?: string) {
      if (
        !p ||
        p.usageMetadata?.apiKeyBilling ||
        (p.usageMetadata?.signedOutAt && p.usageMetadata.signedOutAt >= p.updatedAt)
      ) {
        return
      }
      const key = `${p.provider}:${id ?? p.usageMetadata?.readingAccount?.accountId ?? 'default'}`
      if (used.has(key)) {
        return
      }
      used.add(key)
      const n = [...used].filter((k) => k.startsWith(`${p.provider}:`)).length
      const name =
        p.provider === 'codex' ? 'OpenAI' : p.provider[0].toUpperCase() + p.provider.slice(1)
      const account = n === 1 ? name : `${name} ${n}`
      for (const w of [p.session, p.weekly, p.monthly, p.fableWeekly, ...(p.buckets ?? [])]) {
        if (!w || !Number.isFinite(w.usedPercent)) {
          continue
        }
        const label = w === p.fableWeekly ? 'Fable' : 'name' in w ? String(w.name) : ''
        const length = w.windowMinutes > 0 ? duration(w.windowMinutes) : ''
        const window = [length, label].filter(Boolean).join(', ')
        const reset = w.resetsAt
        const at = w.observedAt ?? p.updatedAt
        const left = Math.max(0, Math.min(100, 100 - w.usedPercent))
        const stale =
          !at ||
          now - at > 300000 ||
          p.status === 'error' ||
          p.status === 'unavailable' ||
          (reset != null && reset <= now)
        const k = JSON.stringify([key, window, reset])
        if (active.has(k)) {
          continue
        }
        active.add(k)
        const pts = (series.get(k) ?? []).filter((t) => now - t.at < 4 * 3600000)
        if (!stale && at > (pts.at(-1)?.at ?? 0)) {
          pts.push({ at, left })
        }
        series.set(k, pts.slice(-240))
        const first = pts[0]
        const ends =
          pts.length >= 3 && first.left > left && at - first.at >= 60000
            ? at + (left * (at - first.at)) / (first.left - left)
            : undefined
        result.push({
          account,
          window,
          left,
          reset,
          resetLabel: w.resetDescription ?? undefined,
          at,
          stale,
          out: !stale && ends && reset && ends < reset ? ends : undefined
        })
      }
    }
    for (const key of [
      'claude',
      'codex',
      'gemini',
      'copilot',
      'opencodeGo',
      'kimi',
      'minimax',
      'grok',
      'cursor',
      'zcode',
      'muse',
      'deepseek'
    ] as const) {
      add(state[key])
    }
    for (const x of [
      ...(state.inactiveClaudeAccounts ?? []),
      ...(state.inactiveCodexAccounts ?? [])
    ]) {
      add(x.rateLimits, x.accountId)
    }
    if (state.antigravityAccounts?.length) {
      for (const x of state.antigravityAccounts) {
        add(x.rateLimits, x.accountId)
      }
    } else {
      add(state.antigravity)
    }
    for (const k of series.keys()) {
      if (!active.has(k)) {
        series.delete(k)
      }
    }
    const minimum = new Map<string, number>()
    for (const { account, left } of result) {
      minimum.set(account, Math.min(minimum.get(account) ?? 100, left))
    }
    return result.sort((a, b) => minimum.get(a.account)! - minimum.get(b.account)!)
  }
}
