import { describe, expect, it } from 'vitest'
import { parseUsageText, signedOut } from './usage-text'
import { observeStatusLimits, setClaudeWindows, snapshot, restoreLimits } from './usage'

const now = Date.UTC(2026, 11, 5, 12, 0)
const text = `You are currently using your subscription

Current week (all models): 40% used · day 3 of 7 · resets Dec 10, 9am (America/Chicago)
Current week (Fable): 60% used · resets Dec 10, 9am (America/Chicago)
Current session: 10% used · resets 2pm (America/Chicago)

What's contributing to your usage?`

describe('claude -p /usage text', () => {
  it('reads the week, the model week and the session', () => {
    const rows = parseUsageText(text, now)
    expect(rows.map((r) => [r.name, r.windowMinutes, r.usedPercent])).toEqual([
      ['', 10080, 40],
      ['Fable', 10080, 60],
      ['', 300, 10]
    ])
    expect(rows[0].resetsAt).toBe(Date.UTC(2026, 11, 10, 15))
    expect(rows[2].resetsAt).toBe(Date.UTC(2026, 11, 5, 20))
  })
  it('knows signed out', () => {
    expect(signedOut('Not logged in · Please run /login')).toBe(true)
    expect(signedOut(text)).toBe(false)
  })
})

describe('status line numbers', () => {
  const week = Date.UTC(2026, 11, 10, 15) / 1000
  it('only grow inside one window, never from an older one, and keep model weeks', () => {
    restoreLimits('claude', undefined)
    setClaudeWindows(parseUsageText(text, now))
    observeStatusLimits({ seven_day: { used_percentage: 50, resets_at: week } }, now + 1000)
    const b = () => snapshot('claude')!.buckets!
    expect(b().find((x) => x.windowMinutes === 10080 && !x.name)!.usedPercent).toBe(50)
    observeStatusLimits({ seven_day: { used_percentage: 30, resets_at: week } }, now + 2000)
    expect(b().find((x) => x.windowMinutes === 10080 && !x.name)!.usedPercent).toBe(50)
    observeStatusLimits({ seven_day: { used_percentage: 90, resets_at: week - 7 * 86400 } }, now)
    expect(b().find((x) => x.windowMinutes === 10080 && !x.name)!.usedPercent).toBe(50)
    expect(b().find((x) => x.name === 'Fable')!.usedPercent).toBe(60)
    expect(b().find((x) => x.name === 'Fable')!.observedAt).toBe(now)
    observeStatusLimits(
      { five_hour: { used_percentage: 20, resets_at: Date.UTC(2026, 11, 5, 20, 0, 40) / 1000 } },
      now
    )
    expect(b().filter((x) => x.windowMinutes === 300)).toHaveLength(1)
    expect(b().find((x) => x.windowMinutes === 300)!.usedPercent).toBe(20)
  })
})
