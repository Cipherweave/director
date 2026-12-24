import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

const memory = vi.hoisted(() => ({ own: 400, free: 1500 }))
vi.mock('electron', () => ({
  app: { getAppMetrics: () => [{ pid: 7, memory: { privateBytes: memory.own * 1024 } }] }
}))
const { memoryRule, watchMemory } = await import('./window-memory')
afterEach(() => void vi.useRealTimers())

// Made-up windows, in MB. A healthy one of a large team, a number every ten seconds for 40 minutes: it
// goes up and down between 550 and 1,150, and twice gives nearly everything back.
const healthy = Array.from({ length: 240 }, (_, i) =>
  i % 100 === 99 ? 350 : Math.round(850 + 200 * Math.sin(i / 20) + 100 * Math.sin(i * 2))
)
// Eight windows that grew until they ended, each time with what the computer had left:
const growing: [own: number, free: number][][] = [
  [8, 3000, 600],
  [20, 2600, 300],
  [30, 3400, 500],
  [24, 3000, 1300],
  [40, 2800, 100],
  [90, 4500, 700],
  [36, 3300, 200],
  [60, 3000, 400]
].map(([looks, before, left]) =>
  Array.from({ length: looks }, (_, i) => {
    const part = i / (looks - 1)
    const swing = i > 0 && i < looks - 1 ? 200 * Math.sin(i * 2) : 0
    return [
      Math.round(1000 + 3000 * part + swing),
      Math.round(before + (left - before) * part + Math.abs(swing))
    ]
  })
)
const GB = 1024
/** What the app keeps free on computers of 4, 8, 16, 24 and 64 GB (resources.ts, reserve). */
const keeps = [4, 8, 16, 24, 64].map((gb) => Math.min((gb * GB) / 10, GB))

/** A look every five seconds: `size` says how large a window is so many seconds after it opened. */
function run(
  seconds: number,
  keep: number,
  size: (since: number, now: number) => [own: number, free: number]
) {
  const rule = memoryRule()
  const again: { at: number; own: number }[] = []
  let opened = 0
  for (let now = 0; now < seconds; now += 5) {
    const [own, free] = size(now - opened, now)
    if (rule.look({ own, free, keep, least: Math.min(keep, GB), now: now * 1000 })) {
      again.push({ at: now, own })
      rule.again(now * 1000)
      rule.opened()
      opened = now + 5
    }
  }
  return again
}
function loads(rule: ReturnType<typeof memoryRule>, at: Parameters<typeof rule.look>[0]) {
  const state = rule.look(at)
  if (state) {
    rule.again(at.now)
  }
  return !!state
}
const usual = (now: number) => healthy[Math.floor(now / 10) % healthy.length]
const HOURS = 3600

it('leaves a healthy window alone for four hours, on every computer, however little is free', () => {
  for (const keep of keeps) {
    for (const part of [0.05, 0.25, 0.5, 0.75, 0.99]) {
      expect(run(4 * HOURS, keep, (_, now) => [usual(now), keep * part])).toEqual([])
      // One that opens small and is large a minute later: once, then it is known to need that.
      for (const opens of [150, 250, 385]) {
        const small = run(4 * HOURS, keep, (since, now) => [
          since <= 60 ? opens : usual(now),
          keep * part
        ])
        expect(small.length, `${keep} kept, opens at ${opens}`).toBeLessThanOrEqual(1)
      }
    }
  }
})
it('loads windows that grow a quarter of an hour apart again, whenever the computer is short', () => {
  const rule = memoryRule()
  let now = 0
  const look = (own: number, free: number) =>
    loads(rule, { own, free, keep: GB, least: GB, now: (now += 5) * 1000 })
  for (let round = 0; round < 3; round++) {
    for (const [i, sizes] of growing.entries()) {
      for (let s = 0; s < 15 * 60; s += 5) {
        expect(look(400, 1500)).toBe(false)
      }
      // The fourth ended by itself, with more left than what stays free: the computer was not short.
      expect(
        sizes.some(([own, free]) => look(own, free) || look(own, free)),
        `window ${i}, round ${round}`
      ).toBe(sizes.some(([, free]) => free < GB))
      rule.opened()
    }
  }
})
it('loads a window that grows slowly again and again, at the same size, on every computer', () => {
  for (const keep of keeps) {
    // 2 GB an hour, for twelve hours.
    const again = run(12 * HOURS, keep, (since) => [400 + (since * 2 * GB) / HOURS, keep / 2])
    expect(again.length).toBeGreaterThan(20)
    expect(Math.max(...again.map((a) => a.own))).toBeLessThan(1600)
  }
})
it('does nothing while enough is free, or when loading again gives back less than that', () => {
  const grown = (free: number) => run(HOURS, 2 * GB, (since) => [since < 120 ? 400 : 1400, free])
  expect(grown(2 * GB)).toEqual([])
  expect(grown(1001)).toEqual([])
  expect(grown(1000)).toHaveLength(1)
})
it('acts also when the person keeps a large share free that no window can give back', () => {
  for (const keep of [2.4, 4.8, 12, 32].map((gb) => gb * GB)) {
    const again = run(1500, keep, (since) => [
      since < 120 ? 500 : Math.min(4300, 500 + since * 3),
      Math.max(22, 4000 - since * 3)
    ])
    expect(again[0]?.own).toBeLessThan(2600)
  }
})
it('is not in a circle: a window that is as large again stays, until it doubles that', () => {
  const size = (since: number, now: number): [number, number] => [
    since < 120 ? 400 : now < 5 * HOURS ? 2000 : 4100,
    500
  ]
  expect(run(10 * HOURS, GB, size).map((a) => a.own)).toEqual([2000, 4100])
})
it('begins anew after a window that ended by itself: that one did grow', () => {
  const rule = memoryRule()
  const look = (own: number, now: number) =>
    loads(rule, { own, free: 500, keep: GB, least: GB, now: now * 1000 })
  look(400, 0)
  expect(look(2000, 65)).toBe(true)
  rule.opened()
  look(400, 70)
  expect(look(4400, 200)).toBe(false)
  rule.opened()
  look(400, 210)
  expect(look(2000, 275)).toBe(true)
})

/** A window as Electron shows it. `holds` is what it answers (HOLDS), `slow` how late. */
async function opened() {
  vi.useFakeTimers({ now: 1e9 })
  const GiB = GB * GB
  vi.stubGlobal('process', {
    ...process,
    platform: 'win32',
    getSystemMemoryInfo: () => ({
      total: 24 * GiB,
      free: memory.free * GB,
      swapTotal: 48 * GiB,
      swapFree: 24 * GiB
    })
  })
  const window = Object.assign(new EventEmitter(), {
    holds: 0,
    slow: 0,
    ended: 0,
    isDestroyed: () => false,
    getOSProcessId: () => 7,
    executeJavaScript: () => new Promise((d) => setTimeout(() => d(window.holds), window.slow)),
    forcefullyCrashRenderer: () => void window.ended++
  })
  Object.assign(memory, { own: 400, free: 1500 })
  watchMemory(window as never, () => {})
  window.emit('did-finish-load')
  await vi.advanceTimersByTimeAsync(91_000)
  const short = async (free: number) => {
    Object.assign(memory, { own: 2500, free })
    await vi.advanceTimersByTimeAsync(4500)
    return window.ended
  }
  return { window, short }
}
it('asks the window at the last moment: a dialog opened just now holds it, until it is urgent', async () => {
  const { window, short } = await opened()
  window.holds = 1
  expect(await short(900)).toBe(0)
  await vi.advanceTimersByTimeAsync(5000)
  expect(window.ended).toBe(0)
  memory.free = 400
  await vi.advanceTimersByTimeAsync(5000)
  expect(window.ended).toBe(1)
})
it('never ends the window while a message is on its way', async () => {
  const { window, short } = await opened()
  window.holds = 2
  expect(await short(22)).toBe(0)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(window.ended).toBe(0)
  window.holds = 0
  await vi.advanceTimersByTimeAsync(5000)
  expect(window.ended).toBe(1)
})
it('lets a key or a click that comes before the answer go first', async () => {
  for (const type of ['rawKeyDown', 'mouseDown', 'mouseUp', 'gestureTap']) {
    const { window, short } = await opened()
    window.slow = 2000
    await short(22)
    window.emit('input-event', {}, { type })
    await vi.advanceTimersByTimeAsync(2000)
    expect(window.ended).toBe(0)
    window.removeAllListeners()
  }
})
it('measures again when the answer came late', async () => {
  const { window, short } = await opened()
  window.slow = 60_000
  await short(400)
  memory.free = 8000
  await vi.advanceTimersByTimeAsync(60_000)
  expect(window.ended).toBe(0)
  // The next question, and that one is still true when it is answered.
  window.slow = 0
  memory.free = 400
  await vi.advanceTimersByTimeAsync(5000)
  expect(window.ended).toBe(1)
})
it('is not urgent while the person only keeps much free', () => {
  const look = (free: number) => {
    const rule = memoryRule()
    const at = { free, keep: 6 * GB, least: GB }
    rule.look({ ...at, own: 400, now: 0 })
    return rule.look({ ...at, own: 3000, now: 65_000 })
  }
  expect([look(2000), look(500)]).toEqual(['short', 'urgent'])
})
it('ends a window nobody is busy in, once', async () => {
  const { window, short } = await opened()
  expect(await short(900)).toBe(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(window.ended).toBe(1)
})
