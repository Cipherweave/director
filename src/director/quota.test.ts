import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { View } from './shared'

const asked: number[] = []
let fail = false
let slow = 0
vi.mock('./runtime', () => ({
  root: mkdtempSync(join(tmpdir(), 'quota-')),
  guestHome: () => '/home/me',
  terminalHome: '/home/me'
}))
vi.mock('./limits', async () => {
  const { setClaudeWindows } = await import('./usage')
  return {
    quotaReader: () => async () => {
      asked.push(Date.now())
      if (slow) {
        await new Promise((r) => setTimeout(r, slow))
      }
      if (fail) {
        throw new Error('no answer')
      }
      const row = { name: '', usedPercent: 40, windowMinutes: 10080 }
      setClaudeWindows([{ ...row, resetsAt: Date.now() + 9e7, resetDescription: null }])
      return true
    }
  }
})
const { automaticLimits } = await import('./quota')
const { observeStatusLimits } = await import('./usage')
const view = (state: string) =>
  ({
    folder: '/work',
    available: ['claude'],
    board: { areas: [], nodes: [{ id: 'm', agent: 'claude', state, completedTurn: true }] }
  }) as unknown as View
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60000)
let limits: ReturnType<typeof automaticLimits>
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((asked.at(-1) ?? Date.UTC(2026, 11, 19)) + 9e6)
  asked.length = 0
  fail = false
})
afterEach(() => {
  limits.stop()
  vi.useRealTimers()
})
const start = (state: string) => {
  const v = view(state)
  limits = automaticLimits(v, new Map(), () => undefined)
  limits.refresh(v)
  return v
}

it('asks about every minute while Claude works, every three minutes while it rests', async () => {
  start('Working')
  await minutes(9.5)
  expect(asked.length).toBeGreaterThanOrEqual(8)
  limits.stop()
  asked.length = 0
  await minutes(9)
  start('Idle')
  await minutes(9.5)
  expect(asked.length).toBeGreaterThanOrEqual(3)
  expect(asked.length).toBeLessThanOrEqual(5)
})
it('its own reading does not count as the status line, also when it takes a while', async () => {
  slow = 4000
  start('Working')
  await minutes(9.5)
  slow = 0
  expect(asked.length).toBeGreaterThanOrEqual(8)
})
it('a reading that fails right after the start is tried again ten seconds later', async () => {
  fail = true
  start('Working')
  await minutes(0.05)
  expect(asked.length).toBe(1)
  fail = false
  await minutes(0.2)
  expect(asked.length).toBe(2)
})
it('asks less often while the status line already brings the numbers', async () => {
  start('Working')
  const week = Date.now() / 1000 + 90000
  for (let i = 0; i < 18; i++) {
    await minutes(0.5)
    observeStatusLimits({ seven_day: { used_percentage: 41, resets_at: week } })
  }
  expect(asked.length).toBeLessThanOrEqual(5)
})
it('a failed read keeps the numbers, says it tries again, and Refresh asks at once', async () => {
  const v = start('Idle')
  await minutes(1.1)
  fail = true
  await limits.request('claude', true)
  const n = asked.length
  expect(v.quotas?.claude).toMatchObject({ error: undefined, failed: true, busy: false })
  await minutes(1.1)
  expect(asked.length).toBe(n + 1)
  fail = false
  await limits.request('claude', true)
  expect(asked.length).toBe(n + 2)
  expect(v.quotas?.claude?.failed).toBeUndefined()
})
it('Refresh starts no program while every number is younger than a minute', async () => {
  start('Idle')
  await minutes(0.1)
  expect(await limits.request('claude', true)).toBe(true)
  expect(asked.length).toBe(1)
  await minutes(1)
  const week = Date.now() / 1000 + 90000
  observeStatusLimits({ seven_day: { used_percentage: 41, resets_at: week } })
  await limits.request('claude', true)
  expect(asked.length).toBe(1)
  await minutes(1.1)
  await limits.request('claude', true)
  expect(asked.length).toBe(2)
})
it('one read at a time, also when an answer takes a minute, and a pause after it', async () => {
  slow = 60000
  const v = start('Working')
  await minutes(0.5)
  expect(v.quotas?.claude?.busy).toBe(true)
  void limits.request('claude', true)
  expect(asked.length).toBe(1)
  await minutes(0.6)
  expect(v.quotas?.claude?.busy).toBe(false)
  expect(asked.length).toBe(1)
  await minutes(1.1)
  slow = 0
  expect(asked.length).toBe(2)
})

it('tries again by itself after a Refresh that failed, also before the first turn is over', async () => {
  const v = view('Idle')
  v.board.nodes[0].completedTurn = false
  v.settings = { realTerminal: true } as View['settings']
  limits = automaticLimits(v, new Map(), () => undefined)
  limits.refresh(v)
  await minutes(1)
  expect(asked.length).toBe(0)
  fail = true
  await limits.request('claude', true)
  fail = false
  await minutes(0.3)
  expect(asked.length).toBe(2)
})
