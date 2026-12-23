// Every check of Claude's limits reads gigabytes: few of them, and still in time for the share of
// the plan that stays for the person.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { limitsReader } from '../main/memory/map-limits'
import type { Computer } from '../shared/agent-map/resources'
import type { View } from './shared'

const asked: number[] = []
let running = 0
let together = 0
let fail = false
let answer = 4000
/** What is really used now, and when the window starts again. */
let used = () => 40
let resets = 0
vi.mock('./runtime', () => ({
  root: mkdtempSync(join(tmpdir(), 'pace-')),
  guestHome: () => '/home/me',
  terminalHome: '/home/me'
}))
vi.mock('./limits', async () => {
  const { setClaudeWindows } = await import('./usage')
  return {
    quotaReader: () => async () => {
      const began = Date.now()
      asked.push(began)
      together = Math.max(together, ++running)
      const row = { name: '', usedPercent: used(), windowMinutes: 300, resetsAt: resets }
      await new Promise((r) => setTimeout(r, answer))
      running--
      if (fail) {
        throw new Error('no answer')
      }
      setClaudeWindows([{ ...row, resetDescription: null }], began)
      return true
    }
  }
})
const { automaticLimits } = await import('./quota')
const { observeStatusLimits, snapshot, restoreLimits } = await import('./usage')
const { pushable } = await import('./room')
const read = limitsReader()
const shown = () => read({ claude: snapshot('claude') }, Date.now())
const mayStart = () => pushable({ limits: shown() } as Computer, { agent: 'claude' }, 5)
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60000)
let limits: ReturnType<typeof automaticLimits>
let day = Date.UTC(2026, 11, 22)
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((day += 86400000))
  restoreLimits('claude')
  asked.length = running = together = 0
  fail = false
  answer = 4000
  used = () => 40
  resets = Date.now() + 5 * 3600000
  const v = {
    folder: '/work',
    available: ['claude'],
    board: { nodes: [{ id: 'm', agent: 'claude', state: 'Working', completedTurn: true }] }
  } as unknown as View
  limits = automaticLimits(v, new Map(), () => undefined)
  limits.refresh(v)
})
afterEach(() => {
  limits.stop()
  vi.useRealTimers()
})

it('a working hour: four or five checks, and new agents may start all the time', async () => {
  await minutes(1)
  let refused = 0
  for (let i = 0; i < 59 * 6; i++) {
    await minutes(1 / 6)
    // Every turn that ends looks at the limits too.
    limits.refresh()
    refused += mayStart() ? 0 : 1
  }
  console.log('checks in an hour:', asked.length)
  expect(asked.length).toBeGreaterThanOrEqual(4)
  expect(asked.length).toBeLessThanOrEqual(5)
  expect(refused).toBe(0)
})
it('fresh numbers from an agent: no check, however old the number of one model; without them as before', async () => {
  await minutes(1)
  const fable = { name: 'Fable', usedPercent: 40, windowMinutes: 10080, resetsAt: resets }
  const now = snapshot('claude')!
  const old = { ...fable, resetDescription: null, observedAt: Date.now() }
  restoreLimits('claude', { ...now, buckets: [...now.buckets!, old] })
  asked.length = 0
  for (let i = 0; i < 120; i++) {
    observeStatusLimits({ five_hour: { used_percentage: 92, resets_at: resets / 1000 } })
    await minutes(1 / 2)
  }
  expect(asked.length).toBe(0)
  expect(snapshot('claude')!.buckets!.some((b) => b.name === 'Fable')).toBe(true)
  // The person's own Refresh looks at once, however fresh the agents' numbers are. A limit an agent
  // has hit is looked at a minute after that.
  const line = () =>
    observeStatusLimits({ five_hour: { used_percentage: 92, resets_at: resets / 1000 } })
  line()
  void limits.request('claude', true)
  expect(asked.length).toBe(1)
  await minutes(1 / 10)
  limits.reached('claude')
  for (let i = 0; i < 4; i++) {
    await minutes(1 / 2)
    line()
  }
  expect(asked.length).toBe(2)
  asked.length = 0
  // The agents are quiet: their numbers get old and Claude is asked again.
  await minutes(7)
  expect(asked.length).toBeGreaterThanOrEqual(1)
})
it('under 10 % left: every five minutes', async () => {
  used = () => 91
  await minutes(16)
  asked.length = 0
  await minutes(60)
  expect(asked.length).toBeGreaterThanOrEqual(11)
  expect(asked.length).toBeLessThanOrEqual(13)
})
it('a status line that brings the plan under 10 % is enough for that', async () => {
  await minutes(6)
  observeStatusLimits({ five_hour: { used_percentage: 92, resets_at: resets / 1000 } })
  await minutes(5.2)
  expect(asked.length).toBe(2)
})
// The lowest real share at which a start still passed. Checked every minute (before) it was
// 0.4 under the kept share at 20 % an hour; half a point more is allowed. At 40 % an hour only the
// status lines of running agents are quick enough: the last row says how far it can go.
it.each([5, 15, 30].flatMap((keep) => [4, 12, 20, 40].map((pace) => ({ keep, pace }))))(
  '$keep % kept, $pace % an hour: starts stop near the kept share',
  async ({ keep, pace }) => {
    // The checks may fall anywhere: every start of the count is tried, the worst one counts.
    const v = {
      folder: '/work',
      available: ['claude'],
      settings: { keep },
      board: {
        nodes: [{ id: 'm', agent: 'claude', state: 'Working', completedTurn: true }]
      }
    } as unknown as View
    limits.refresh(v)
    const kept = () => read({ claude: snapshot('claude') }, Date.now(), keep)
    const may = () => pushable({ limits: kept() } as Computer, { agent: 'claude' }, keep)
    let least = 100
    for (let part = 0; part < 1; part += 0.02) {
      const from = Date.now()
      resets = from + 40 * 3600000
      used = () => Math.min(100, 80 - keep + part * 5 + ((Date.now() - from) / 3600000) * pace)
      restoreLimits('claude')
      limits.refresh()
      await minutes(1.2)
      while (may() && used() < 100) {
        least = Math.min(least, 100 - used())
        await minutes(1 / 12)
      }
      await minutes(20)
    }
    console.log(`${keep} % kept, ${pace} % an hour: lowest start at`, least.toFixed(1))
    expect(least).toBeGreaterThan(pace > 20 ? keep - 5.1 : keep - 0.9)
  }
)
it('after a limit message a failing check leaves starts open for five minutes at most', async () => {
  await minutes(3)
  fail = true
  limits.reached('claude')
  const { currentLimits } = await import('./usage')
  const open = () => pushable({ limits: currentLimits() } as Computer, { agent: 'claude' }, 15)
  await minutes(1.9)
  expect(open()).toBe(true)
  await minutes(0.3)
  expect(open()).toBe(false)
  fail = false
  await minutes(6)
  expect(open()).toBe(true)
})
it('however fast it is used: a running agent that shows its numbers stops starts at once', async () => {
  await minutes(3)
  observeStatusLimits({ five_hour: { used_percentage: 95.5, resets_at: resets / 1000 } })
  expect(mayStart()).toBe(false)
  expect(asked.length).toBe(1)
})
it('asks at once when an agent was told the limit is reached, once for many agents', async () => {
  await minutes(3)
  used = () => 100
  for (let i = 0; i < 5; i++) {
    limits.reached('claude')
  }
  expect(asked.length).toBe(2)
  await minutes(0.1)
  expect(mayStart()).toBe(false)
})
it('a limit that is shown as used up is not asked for again at every message', async () => {
  await minutes(3)
  used = () => 100
  for (let i = 0; i < 9; i++) {
    limits.reached('claude')
    await minutes(0.5)
  }
  expect(asked.length).toBe(2)
})
it('numbers seconds old do not swallow that: asked when they are a minute old', async () => {
  await minutes(0.2)
  limits.reached('claude')
  expect(asked.length).toBe(1)
  await minutes(1)
  expect(asked.length).toBe(2)
})
it('asks when the window has started again', async () => {
  await minutes(2)
  const soon = Math.floor(Date.now() / 1000) + 7 * 60
  restoreLimits('claude')
  observeStatusLimits({ five_hour: { used_percentage: 99, resets_at: soon } })
  resets = soon * 1000
  used = () => 99
  limits.refresh()
  await minutes(6.9)
  const before = asked.length
  resets += 5 * 3600000
  used = () => 0
  await minutes(0.3)
  expect(asked.length).toBe(before + 1)
  expect(mayStart()).toBe(true)
})
it('never two at a time, whoever asks', async () => {
  answer = 90000
  for (let i = 0; i < 40; i++) {
    await minutes(0.5)
    limits.refresh()
    limits.reached('claude')
    void limits.request('claude', true)
  }
  expect(together).toBe(1)
})
it('a failed check is tried again soon, however fresh the numbers of the agents are', async () => {
  await minutes(2)
  fail = true
  asked.length = 0
  limits.reached('claude')
  for (let i = 0; i < 6; i++) {
    observeStatusLimits({ five_hour: { used_percentage: 50, resets_at: resets / 1000 } })
    await minutes(1 / 6)
  }
  expect(asked.length).toBeGreaterThanOrEqual(2)
})
it('a check that keeps failing is no heavier: three quick tries, then every five minutes', async () => {
  fail = true
  await minutes(60)
  expect(asked.length).toBeLessThanOrEqual(16)
})
it('a newer number of a running agent stays, also of a window that has just begun', async () => {
  answer = 60000
  await minutes(16)
  expect(asked.length).toBe(2)
  const next = resets + 5 * 3600000
  observeStatusLimits({ five_hour: { used_percentage: 3, resets_at: next / 1000 } })
  const at = Date.now()
  await minutes(1)
  expect(shown()[0]).toMatchObject({ left: 97, at })
})
it('the time shown is the time of the number', async () => {
  await minutes(12)
  expect(Math.round((Date.now() - shown()[0].at) / 60000)).toBe(12)
})
