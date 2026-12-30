// A check of Claude's limits reads the saved chats of weeks. While a Claude agent is open and brings
// the numbers itself, the app makes none on its own.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { View } from './shared'

const asked: number[] = []
/** The file is written in real time, whatever the clock of the test says. */
const really = setTimeout
const lines = vi.hoisted(() => [] as string[])
/** The same folder over a restart of the app. */
const root = await vi.hoisted(async () => {
  const [fs, os, path] = await Promise.all([
    import('node:fs'),
    import('node:os'),
    import('node:path')
  ])
  return fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-'))
})
vi.mock('./signals', () => ({ recorder: () => (line: string) => void lines.push(line) }))
vi.mock('./runtime', () => ({
  root,
  guestHome: () => '/home/me',
  terminalHome: '/home/me'
}))
let resets = 0
vi.mock('./limits', () => ({
  quotaReader: () => async () => {
    asked.push(Date.now())
    await new Promise((r) => setTimeout(r, 30000))
    // The numbers of the app that runs now, not of the one before the restart.
    const row = { name: '', usedPercent: 40, windowMinutes: 10080, resetDescription: null }
    usage.setClaudeWindows([{ ...row, resetsAt: resets }])
    return true
  }
}))
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60000)
let limits: { stop(): void; refresh(v?: View): void; reached(a: 'claude'): void } & Record<
  string,
  unknown
>
let usage: typeof import('./usage')
const clients = new Map([['m', {}]]) as never
const view = () =>
  ({
    folder: '/work',
    available: ['claude'],
    board: {
      nodes: [{ id: 'm', agent: 'claude', state: 'Idle', interactive: true, conversation: 'c' }]
    }
  }) as unknown as View
async function start(open = clients) {
  vi.resetModules()
  usage = await import('./usage')
  const { automaticLimits } = await import('./quota')
  const v = view()
  limits = automaticLimits(v, open, () => undefined) as never
  ;(limits.refresh as (v: View, c: never) => void)(v, open)
}
const line = () =>
  usage.observeStatusLimits({ seven_day: { used_percentage: 41, resets_at: resets / 1000 } })
let day = Date.UTC(2026, 11, 29)
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime((day += 86400000))
  resets = Date.now() + 5 * 86400000
  asked.length = lines.length = 0
})
afterEach(async () => {
  limits.stop()
  vi.useRealTimers()
  // The next test loads the writer anew: a write of this one that comes late would throw its file out.
  const { fileWork } = await import('./file-writer')
  await fileWork(join(root, 'limits.json'), async () => undefined)
})

it('an open agent that brought numbers: no check in eight quiet hours', async () => {
  await start()
  await minutes(1)
  line()
  asked.length = 0
  await minutes(8 * 60)
  expect(asked.length).toBe(0)
})
it('the person’s Refresh, a limit message and a new window are still looked at, each once', async () => {
  await start()
  await minutes(1)
  line()
  asked.length = 0
  await minutes(30)
  void (limits.request as (a: string, force: boolean) => unknown)('claude', true)
  await minutes(3)
  expect(asked.length).toBe(1)
  limits.reached('claude')
  await minutes(3)
  expect(asked.length).toBe(2)
  resets = Date.now() + 10 * 60000
  usage.restoreLimits('claude')
  line()
  await minutes(8)
  expect(asked.length).toBe(2)
  resets += 7 * 86400000
  await minutes(10)
  expect(asked.length).toBe(3)
})
it('no agent is open: every 15 minutes as before', async () => {
  await start(new Map() as never)
  await minutes(1)
  line()
  asked.length = 0
  await minutes(60)
  expect(asked.length).toBeGreaterThanOrEqual(3)
})
it('a start of the app right after the last one makes no check while the chats open', async () => {
  await start()
  await minutes(5)
  limits.stop()
  const saved = () => JSON.parse(readFileSync(join(root, 'limits.json'), 'utf8'))['local.claude']
  while ((saved()?.data?.updatedAt ?? 0) < day) {
    await new Promise((r) => really(r, 5))
  }
  asked.length = 0
  await start()
  await minutes(4)
  line()
  await minutes(60)
  expect(asked.length).toBe(0)
})
it('each check is written down with its length', async () => {
  await start()
  await minutes(2)
  expect(lines[0]).toBe('check of Claude began')
  expect(lines[1]).toBe('check of Claude ended after 30 s with an answer')
})
