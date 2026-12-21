import { describe, expect, it } from 'vitest'
import { parseUsageText, signedOut } from './usage-text'
import { observeStatusLimits, setClaudeWindows, snapshot, restoreLimits } from './usage'

const now = Date.UTC(2026, 11, 19, 12, 0)
const text = `You are currently using your subscription

Current week (all models): 45% used · day 2 of 7 · resets Dec 24, 1pm (America/New_York)
Current week (Fable): 75% used · resets Dec 24, 1pm (America/New_York)
Current session: 12% used · resets 3pm (America/New_York)

What's contributing to your usage?`

describe('claude -p /usage text', () => {
  it('reads the week, the model week and the session', () => {
    const rows = parseUsageText(text, now)
    expect(rows.map((r) => [r.name, r.windowMinutes, r.usedPercent])).toEqual([
      ['', 10080, 45],
      ['Fable', 10080, 75],
      ['', 300, 12]
    ])
    expect(rows[0].resetsAt).toBe(Date.UTC(2026, 11, 24, 18))
    expect(rows[2].resetsAt).toBe(Date.UTC(2026, 11, 19, 20))
  })
  it('knows signed out', () => {
    expect(signedOut('Not logged in · Please run /login')).toBe(true)
    expect(signedOut(text)).toBe(false)
  })
})

describe('status line numbers', () => {
  const week = Date.UTC(2026, 11, 24, 18) / 1000
  it('only grow inside one window, never from an older one, and keep model weeks', () => {
    restoreLimits('claude', undefined)
    setClaudeWindows(parseUsageText(text, now))
    observeStatusLimits({ seven_day: { used_percentage: 50, resets_at: week } }, now + 1000)
    const b = () => snapshot('claude')!.buckets!
    expect(b().find((x) => x.windowMinutes === 10080 && !x.name)!.usedPercent).toBe(50)
    observeStatusLimits({ seven_day: { used_percentage: 40, resets_at: week } }, now + 2000)
    expect(b().find((x) => x.windowMinutes === 10080 && !x.name)!.usedPercent).toBe(50)
    observeStatusLimits({ seven_day: { used_percentage: 90, resets_at: week - 7 * 86400 } }, now)
    expect(b().find((x) => x.windowMinutes === 10080 && !x.name)!.usedPercent).toBe(50)
    expect(b().find((x) => x.name === 'Fable')!.usedPercent).toBe(75)
    expect(b().find((x) => x.name === 'Fable')!.observedAt).toBe(now)
    observeStatusLimits(
      { five_hour: { used_percentage: 20, resets_at: Date.UTC(2026, 11, 19, 20, 0, 40) / 1000 } },
      now
    )
    expect(b().filter((x) => x.windowMinutes === 300)).toHaveLength(1)
    expect(b().find((x) => x.windowMinutes === 300)!.usedPercent).toBe(20)
  })
})
