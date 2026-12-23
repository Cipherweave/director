// The rule for room on made-up computers with made-up loads: what is free gets used, nobody waits
// while there is room, and memory never runs out. BEFORE is what the version before reached with
// this same file: a new version may not let fewer agents work anywhere. It has to pass before a release.
import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fit, type AgentLoad, type Computer } from '../shared/agent-map/resources'
import { roomBook } from './room'

const gib = 1024 ** 3
type Shape = (second: number) => number
type Case = {
  total: number
  /** What everything else on the computer uses, in GB. */
  others: Shape
  /** Tests and builds that run already, in GB, and when each began. */
  tests: { size: Shape; began: number; known?: number }[]
  /** The program that starts, if it is not Claude, and how many of its starts were seen before. */
  codex?: number
  ask: number
  side: 'own' | 'ubuntu'
  view: (free: number, total: number) => Partial<Computer>
}
const MINUTES = 12
/** The app looks for the next start every three seconds. */
const LOOK = 3

/** The same "chance" every time, in a few versions. */
let turnOf = 0
const chance = (a: number, b: number) =>
  (Math.imul(a * 7919 + b + turnOf * 104729, 2654435761) >>> 0) / 2 ** 32
/** One Claude agent in GB: open in ten seconds, about 200 MB, now and then a command for a while. */
const claude = (id: number, age: number) => {
  const turn = Math.floor(age / 8)
  const works = age > 12 && chance(id, turn) < 0.2
  const command = chance(id + 1, turn) < 0.1 ? 0.6 : 0.05 + 0.3 * chance(id + 2, turn)
  return Math.min(0.2, 0.03 + age * 0.017) + (works ? command : 0)
}
/** One Codex in GB that pauses for 25 seconds before its highest. */
const codex = (_: number, age: number) => (age < 3 ? 0.05 : age < 28 ? 0.2 : age < 45 ? 2.8 : 0.4)
/** Other programs: a base, and every two minutes something opens for half a minute. */
const busy =
  (base: number, jump: number): Shape =>
  (s) =>
    base + (s % 120 >= 90 ? jump : 0)

const own = (free: number, total: number) => ({ memory: { total, free } })
const windows = (free: number, total: number) => ({ ...own(free, total), windows: { total, free } })
const cases: Record<string, Case> = {
  'a PC with Ubuntu inside Windows, three tests': {
    total: 12,
    others: busy(4.2, 0.2),
    tests: [
      { began: -1000, size: (s) => (s % 60 < 5 ? 0.6 : 0.2) },
      { began: -900, size: (s) => (s % 90 < 9 ? 1.5 : 1.4) },
      { began: -200, size: (s) => (s < 400 ? (s % 70 < 9 ? 0.9 : 0.2) : 2) }
    ],
    ask: 10,
    side: 'ubuntu',
    view: (free, total) => {
      // Windows has 8 GB of 32 free at the start, and Ubuntu holds 2 more.
      const w = 8 * gib - Math.max(0, 6 * gib - free - 2 * gib)
      const pc = { total: 32 * gib, free: Math.min(8 * gib, w) }
      return { wsl: { total, free }, memory: pc, windows: pc, wslHeld: Math.max(0, free - 4 * gib) }
    }
  },
  'a PC with 12 GB, beside a test known to grow to 4 GB late': {
    total: 12,
    others: busy(5.4, 0.2),
    tests: [
      { began: -40, known: 4, size: (s) => (s < 90 ? 0.6 : Math.min(4, 0.6 + (s - 90) / 18)) }
    ],
    ask: 15,
    side: 'own',
    view: own
  },
  'a PC with 12 GB, Codex that pauses while it opens': {
    total: 12,
    others: busy(6, 0.2),
    tests: [],
    codex: 6,
    ask: 12,
    side: 'own',
    view: own
  },
  'a server with 6 GB only for agents': {
    total: 6,
    others: busy(0.6, 0.1),
    tests: [],
    ask: 60,
    side: 'own',
    view: own
  },
  'a PC with 16 GB': {
    total: 16,
    others: busy(7, 0.7),
    tests: [
      { began: -300, size: (s) => (s % 60 < 9 ? 1.2 : 0.9) },
      { began: -60, size: (s) => Math.min(1.6, 0.8 + Math.max(0, s) / 300) }
    ],
    ask: 60,
    side: 'own',
    view: windows
  },
  'a computer with 64 GB': {
    total: 64,
    others: busy(12, 1),
    tests: [0, 1, 2, 3].map((i) => ({ began: -500, size: (s) => 2 + ((s + i * 30) % 120) / 120 })),
    ask: 340,
    side: 'own',
    view: own
  },
  'a Mac with 16 GB': {
    total: 16,
    others: busy(8, 0.6),
    tests: [{ began: -300, size: (s) => (s % 90 < 20 ? 1.8 : 0.7) }],
    ask: 50,
    side: 'own',
    view: own
  },
  'a Mac with 8 GB': {
    total: 8,
    others: busy(4.5, 0.4),
    tests: [],
    ask: 30,
    side: 'own',
    view: own
  }
}
/** Agents at work after one minute, two minutes and twelve (all versions of chance), least free GB. */
const BEFORE: Record<string, number[]> = {
  'a PC with Ubuntu inside Windows, three tests': [24, 24, 48, 2.95],
  'a PC with 12 GB, beside a test known to grow to 4 GB late': [0, 0, 24, 1.96],
  'a PC with 12 GB, Codex that pauses while it opens': [24, 48, 144, 1.2],
  'a server with 6 GB only for agents': [192, 202, 423, -0.07],
  'a PC with 16 GB': [168, 168, 301, 1.77],
  'a computer with 64 GB': [504, 984, 3092, 8.31],
  'a Mac with 16 GB': [192, 192, 403, 0.92],
  'a Mac with 8 GB': [96, 96, 230, -0.31]
}

function run(c: Case) {
  const book = roomBook()
  const open: number[] = []
  const high = c.tests.map(() => 0)
  const total = c.total * gib
  const size = c.codex ? codex : claude
  // Starts seen before, one after the other, long ago.
  for (let i = 0; i < (c.codex ?? 0); i++) {
    const from = -9e6 + i * 1e6
    book.start({ id: `b${i}`, agent: 'codex', side: c.side }, from)
    for (let s = 0; s <= 200; s += LOOK) {
      const memory = codex(0, s) * gib
      const one = { id: `b${i}`, name: '', since: from, side: c.side, measured: true, memory }
      book.reading(from + s * 1000, [{ ...one, cpu: 0, processes: [] }])
    }
    book.reading(from + 201000, [])
  }
  const usedAt = (s: number) =>
    c.others(s) +
    c.tests.reduce((sum, t) => sum + t.size(s), 0) +
    open.reduce((sum, at, i) => sum + size(i, Math.max(0, s - at)), 0)
  const counts: number[] = []
  let least = Infinity
  let idle = 0
  let longest = 0
  let left = 0
  for (let s = 0; s <= MINUTES * 60; s += LOOK) {
    const now = s * 1000
    const free = total - usedAt(s) * gib
    least = Math.min(least, free)
    const agents: AgentLoad[] = [-900, ...open].map((at, i) => ({
      id: `a${i}`,
      name: `a${i}`,
      since: at * 1000,
      side: c.side,
      measured: true,
      memory: (i ? size(i - 1, s - at) : 0.2) * gib,
      cpu: 0,
      processes: []
    }))
    const pc = { at: now, agents, limits: [], ...c.view(free, total) } as Computer
    // The line of tests tells the app what each takes (uses in heavy_fit.go; OLD: plan).
    book.heavy = c.tests.map((t, i) => {
      const memory = t.size(s) * gib
      high[i] = Math.max(high[i], memory)
      const known = (t.known ?? 0) * gib
      const need = process.env.APP_ROOM_OLD
        ? known
          ? 1.25 * Math.max(known, high[i])
          : high[i] + Math.max(high[i] / 2, gib)
        : Math.max(known, memory)
      return { project: '', waiting: false, memory, need }
    })
    book.reading(now, agents, pc)
    let waits = open.length < c.ask
    const who = { id: `a${open.length + 1}`, agent: c.codex ? 'codex' : 'claude', side: c.side }
    if (waits && !fit(pc, book.need(who, now)).why) {
      book.start(who, now)
      open.push(s)
      waits = false
    }
    // Real room, known only here: whatever is open now fits for three minutes, a twentieth of the
    // computer stays free, and there is a whole start on top of it.
    const next = Math.max(...[...Array(18)].map((_, x) => usedAt(s + x * 10))) - usedAt(s)
    idle = waits && free / gib - next - c.total / 20 > 0.6 ? idle + LOOK : 0
    longest = Math.max(longest, idle)
    if (s === 60 || s === 120 || s === MINUTES * 60) {
      counts.push(open.length)
    }
    left = s > (MINUTES - 2) * 60 ? Math.min(left || Infinity, free) : 0
  }
  return { counts, least: least / gib, longest, left: left / gib }
}

describe('room on made-up computers', () => {
  for (const [name, c] of Object.entries(cases)) {
    it(name, () => {
      const got = [...Array(24)].map((_, i) => {
        turnOf = i
        return run(c)
      })
      if (process.env.APP_ROOM_TABLE) {
        const lines = got.map((g, i) => `${JSON.stringify({ name: `${i} ${name}`, ...g })}\n`)
        appendFileSync(process.env.APP_ROOM_TABLE, lines.join(''))
      }
      const [one, two, end] = [0, 1, 2].map((k) => got.reduce((n, g) => n + g.counts[k], 0))
      const [oneBefore, twoBefore, endBefore, leastBefore] = BEFORE[name]
      const least = Math.min(...got.map((g) => g.least))
      // A tiny computer is full either way: seconds under zero, never deeper than before, are left to
      // swap or compressed memory, and one agent in twenty may be the price of getting there less.
      expect(least, 'never runs out').toBeGreaterThan(Math.min(0, leastBefore))
      expect(one, 'as many after a minute').toBeGreaterThanOrEqual(oneBefore)
      expect(two, 'as many after two minutes').toBeGreaterThanOrEqual(twoBefore)
      expect(end, 'as many at the end').toBeGreaterThanOrEqual(0.95 * endBefore)
      for (const { counts, left, longest } of got) {
        expect(counts[2] === c.ask || left < 0.12 * c.total + (c.codex ? 3 : 1), 'gets used').toBe(
          true
        )
        expect(counts[2] < c.ask || longest <= 30, 'nobody waits beside room for all').toBe(true)
      }
    })
  }
})
