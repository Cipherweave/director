import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assess,
  fit,
  keepMemory,
  reserve,
  spare,
  type AgentLoad,
  type Computer
} from '../shared/agent-map/resources'
import { START_PEAK, heavyNeed, pushable, roomBook } from './room'

const gib = 1024 ** 3
const mib = 1024 ** 2
const GUESS = 500 * mib
/** A made-up PC: Ubuntu with 10 GB inside Windows with 32. */
const pc = (ubuntu: number, windows: number, more: Partial<Computer> = {}): Computer => ({
  at: 0,
  memory: { total: 10 * gib, free: ubuntu },
  wsl: { total: 10 * gib, free: ubuntu },
  windows: { total: 32 * gib, free: windows },
  limits: [],
  agents: [],
  ...more
})
const agent = (id: string, since: number, memory?: number): AgentLoad => ({
  id,
  name: id,
  since,
  side: 'ubuntu',
  measured: memory != null,
  memory: memory ?? 0,
  cpu: 0,
  processes: []
})
const limit = (account: string, left: number, more = {}) => ({
  account,
  window: '5 hours',
  left,
  reset: 9e12,
  at: 0,
  stale: false,
  ...more
})

afterEach(() => keepMemory(undefined))

/** Looks at one Codex every two seconds; `memory` in MB at a second, undefined = not measured. */
function watch(memory: (second: number) => number | undefined, until: number, id = 'x') {
  const book = roomBook()
  const held: Record<number, number> = {}
  const look = (from: number, to: number) => {
    for (let s = from; s <= to; s += 2) {
      const mb = memory(s)
      book.reading(s * 1000, [agent(id, 0, mb == null ? undefined : mb * mib)])
      held[s] = book.need({}).growth!.ubuntu! / mib
    }
  }
  book.start({ id, agent: 'codex', side: 'ubuntu' }, 0)
  look(0, until)
  return { book, held, look }
}

describe('a start holds what it may still take', () => {
  it('until its program has not risen for twenty seconds, by the readings alone', () => {
    const { held } = watch((s) => (s < 20 ? 20 + s * 100 : s < 40 ? 2300 : 300), 120)
    expect(held[10]).toBe(2816 - 1020)
    expect(held[38]).toBe(2816 - 2300)
    expect(held[42]).toBe(0)
  })
  it('all the time a slow program loads, whenever it first moved', () => {
    // Nothing until 60 s, then loading until 150 s.
    const { held } = watch((s) => (s < 60 ? 18 : Math.min(2500, 18 + (s - 60) * 28)), 240)
    for (let s = 0; s <= 160; s += 2) {
      expect(held[s], `${s}`).toBeGreaterThan(290)
    }
    expect(held[240]).toBe(0)
  })
  it('again when it falls and rises once more', () => {
    const { held } = watch((s) => (s < 10 ? 100 : s < 16 ? 900 : s < 26 ? 300 : 900), 60)
    expect(held[20]).toBe(2516)
    expect(held[40]).toBe(1916)
    expect(held[50]).toBe(0)
  })
  it('while nobody measures it, but for three minutes at the most', () => {
    const { held } = watch((s) => (s < 10 ? 20 + s * 90 : undefined), 1000)
    expect(held[170]).toBeGreaterThan(1900)
    expect(held[196]).toBe(0)
    expect(held[1000]).toBe(0)
  })
  it('for a start whose program never came: three minutes when nobody is measured', () => {
    const book = roomBook()
    book.start({ id: 'x', agent: 'codex', side: 'ubuntu' }, 0)
    book.reading(170000, [agent('other', 0)])
    expect(book.flying()).toBe(1)
    book.reading(181000, [agent('other', 0)])
    expect(book.flying()).toBe(0)
  })
  it('no longer when it never moved for three minutes, but again as soon as it does', () => {
    const { held } = watch((s) => (s < 300 ? 18 : 400), 400)
    expect(held[170]).toBe(2798)
    expect(held[190]).toBe(0)
    expect(held[302]).toBe(2416)
    expect(held[380]).toBe(0)
  })
  it('not for work it does long after it opened', () => {
    const { held } = watch((s) => (s < 10 ? 20 : s < 600 ? 300 : 300 + (s - 600) * 20), 700)
    expect(held[500]).toBe(0)
    expect(held[640]).toBe(0)
  })
  it('until it is closed, fails or is gone, and an old one never frees its follower', () => {
    const book = roomBook()
    const codex = { id: 'x', agent: 'codex', side: 'ubuntu' as const }
    const held = () => book.need({}).growth!.ubuntu!
    const old = book.start(codex, 0)
    const follower = book.start(codex, 10)
    book.release(old)
    expect(held()).toBe(START_PEAK)
    book.release(follower)
    expect(held()).toBe(0)
    book.start(codex, 0)
    // A look that measured nobody does not say that it is gone.
    book.reading(70000, [agent('other', 0)])
    expect(book.flying()).toBe(1)
    book.reading(72000, [])
    expect(book.flying()).toBe(0)
    expect(held()).toBe(0)
  })
  it('once: its place becomes its program, also under a new name', () => {
    const book = roomBook()
    book.reading(10, [agent('manager', 1, 200 * mib)])
    book.start({ id: 'candidate', agent: 'codex', side: 'ubuntu' }, 20)
    book.transfer('candidate', 'manager')
    book.reading(30, [agent('manager', 1, 200 * mib)])
    expect(book.flying()).toBe(1)
    book.reading(40, [agent('manager', 21, 200 * mib)])
    expect(book.flying()).toBe(0)
    expect(book.need({}).growth?.ubuntu).toBe(START_PEAK - 200 * mib)
  })
})

it('a sub-agent keeps its seat until its end is told, and its memory counts for a minute', () => {
  const book = roomBook()
  book.rules.most = 2
  const slot = book.start({ id: 'native:1', agent: 'codex', side: 'ubuntu' }, 0)
  const parent = (at: number) => book.reading(at, [agent('parent', 0, 300 * mib)])
  parent(2000)
  const before = book.need({}, 2000)
  for (let at = 4000; at <= 300000; at += 2000) {
    parent(at)
  }
  const after = book.need({}, 300000)
  expect([before.seats, after.seats]).toEqual([0, 0])
  expect(before.growth!.ubuntu! - after.growth!.ubuntu!).toBeGreaterThanOrEqual(GUESS)
  book.release(slot)
  expect(book.need({}, 300000).seats).toBe(1)
})

describe('the highest start seen here', () => {
  const small = (s: number) => (s < 10 ? 20 + s * 100 : 300)
  /** Starts them one after the other in one book; each is looked at for two minutes. */
  function peakAfter(shapes: ((s: number) => number)[]) {
    const book = roomBook()
    shapes.forEach((shape, i) => {
      const from = i * 1000000
      book.start({ id: `c${i}`, agent: 'codex', side: 'ubuntu' }, from)
      for (let s = 0; s <= 200; s += 2) {
        book.reading(from + s * 1000, [agent(`c${i}`, from, shape(s) * mib)])
      }
      book.reading(from + 201000, [])
    })
    return book.need({ agent: 'codex', side: 'ubuntu' }).peak! / mib
  }
  it('replaces the guess after five whole starts, never after a few small ones', () => {
    expect(peakAfter([small, small, small, small])).toBe(2816)
    expect(peakAfter([small, small, small, small, small])).toBe(820)
  })
  it('is then what most of them took: one that tests in its first minute holds nobody back', () => {
    const big = (s: number) => small(s) * 2
    expect(peakAfter([small, small, small, small, big])).toBe(820)
    expect(peakAfter([small, big, big, small, big])).toBe(1640)
  })
  it('of one that pauses before its highest is the highest, not where it paused', () => {
    const pauses = (s: number) => (s < 28 ? 20 + Math.min(s, 3) * 50 : 2800)
    expect(peakAfter([pauses, pauses, pauses, pauses, pauses])).toBe(2800)
  })
  it('goes up at once with a higher one', () => {
    expect(peakAfter([(s) => small(s) * 5])).toBe(4100)
  })
  it('is not learned from one that stopped at its login, loads slowly or is at work', () => {
    const still = () => 110
    const slow = (s: number) => 20 + Math.min(150, s) * 15
    expect(peakAfter([still, still, still, still, still])).toBe(2816)
    expect(peakAfter([slow, slow, slow, slow, slow])).toBe(2816)
  })
})

describe('who may start', () => {
  const c = (free: number, more: Partial<Computer> = {}) =>
    ({ at: 0, memory: { total: 6 * gib, free }, agents: [], limits: [], ...more }) as Computer
  it('starts side by side as long as all of them fit above the margin', () => {
    const book = roomBook()
    let started = 0
    while (!fit(c(4 * gib), book.need({ agent: 'claude' })).why) {
      book.start({ agent: 'claude' }, 0)
      started++
    }
    expect(started).toBe(Math.floor((3 * gib) / GUESS))
  })
  it('counts the first of a kind and the next one twice until the first showed how high it goes', () => {
    const { book } = watch((s) => Math.min(20 + s * 100, 1020), 28)
    const codex = { agent: 'codex', side: 'ubuntu' as const }
    const need = (s: number, who = codex) => {
      const n = book.need(who, s * 1000)
      return [n.peak! / mib, n.growth!.ubuntu! / mib]
    }
    const twice = 2 * 2816
    expect(need(28)).toEqual([twice, twice - 1020])
    // Another kind counts once itself, but not what still opens beside it.
    expect(need(28, { ...codex, agent: 'claude' })).toEqual([500, twice - 1020])
    // With enough memory the second starts at once, with less it waits.
    const big = (free: number) =>
      pc(free, 20 * gib, { memory: { total: 16 * gib, free }, wsl: { total: 16 * gib, free } })
    const ask = (free: number) => fit(big(free), book.need(codex, 28000)).why
    expect([ask(12 * gib), ask(9 * gib)]).toEqual(['', expect.stringMatching(/Ubuntu memory/)])
    // Its last rise is seen at 10 s; 20 s later it is known, and open.
    book.reading(30000, [agent('x', 0, 1020 * mib)])
    expect(need(30)).toEqual([2816, 0])
  })
  it('but for three minutes at the most when it never shows it, or nobody can measure it', () => {
    for (const mb of [18, undefined]) {
      const { book } = watch(() => mb, 178)
      const peak = (s: number) => book.need({ agent: 'codex', side: 'ubuntu' }, s * 1000).peak
      expect([peak(178), peak(180)]).toEqual([2 * START_PEAK, START_PEAK])
    }
  })
  it('the first is always tried, whatever the guess says; not without any free memory', () => {
    const book = roomBook()
    const codex = { agent: 'codex' }
    expect(fit(c(1 * gib), book.need(codex)).why).toBe('')
    expect(fit(c(0.25 * gib), book.need(codex)).why).toMatch(/Not enough free memory/)
    // The first one is tried inside the margin, but still counts as not fitting beside others.
    expect(fit(c(0.4 * gib), book.need(codex))).toMatchObject({ room: 1, why: '' })
    book.reading(0, [agent('a', 0, 100 * mib)])
    expect(fit(c(1 * gib), book.need(codex)).why).toMatch(/Not enough free memory/)
  })
  it('counts the lower of the last two readings: one wrong jump up opens nothing', () => {
    const book = roomBook()
    const look = (free: number, windows = 20 * gib) => {
      const now = pc(free, windows)
      book.reading(0, [agent('a', 0, 100 * mib)], now)
      return fit(now, book.need({ agent: 'claude', side: 'ubuntu' })).why
    }
    const full = expect.stringMatching(/Ubuntu memory/)
    expect(look(1.2 * gib)).toEqual(full)
    expect([look(9 * gib), look(1.2 * gib), look(9 * gib)]).toEqual([full, full, full])
    // Seen twice it is believed; a fall counts at once, in Windows as well.
    expect(look(9 * gib)).toBe('')
    expect(look(9 * gib, 0.9 * gib)).toMatch(/Windows memory/)
    expect(look(9 * gib)).toMatch(/Windows memory/)
    expect(look(9 * gib)).toBe('')
  })
  it('one report looked at twice is one reading, and one that cannot be true is none', () => {
    const book = roomBook()
    const look = (now: Computer) => {
      book.reading(0, [agent('a', 0, 100 * mib)], now)
      return fit(now, book.need({ agent: 'claude', side: 'ubuntu' })).why
    }
    look(pc(1.2 * gib, 20 * gib))
    look(pc(99 * gib, 20 * gib))
    const jump = pc(9 * gib, 20 * gib)
    expect([look(jump), look({ ...jump })]).toEqual(Array(2).fill(expect.stringMatching(/Ubuntu/)))
  })
  it('keeps a tenth of the computer, 1 GB at the most, or the share the person set', () => {
    const keeps = (total: number) =>
      reserve({ ...c(1), memory: { total: total * gib, free: 1 } }, 'memory') / gib
    expect([2, 6, 12, 64].map(keeps)).toEqual([0.2, 0.6, 1, 1].map((n) => expect.closeTo(n, 3)))
    keepMemory(25)
    expect([2, 64].map(keeps)).toEqual([0.5, 16])
  })
  it('a reading that cannot be true starts nothing', () => {
    const bad = [undefined, {}, { total: 0, free: 0 }, { total: gib, free: Number.NaN }]
    for (const memory of [...bad, { total: gib, free: 2 * gib }, { total: gib, free: -1 }]) {
      const got = fit(c(0, { memory: memory as Computer['memory'] }), roomBook().need({}))
      expect(got.why).toMatch(/Waiting for a memory reading/)
    }
  })
  it('Windows under 700 MB stops every start, with Ubuntu or without', () => {
    const windows = { total: 32 * gib, free: 690 * mib }
    const need = roomBook().need({ side: 'ubuntu' })
    expect(fit(pc(9 * gib, 690 * mib, { wslHeld: 8 * gib }), need).room).toBe(0)
    expect(fit(c(690 * mib, { memory: windows, windows }), need).room).toBe(0)
  })
  it('counts what running heavy steps still take; a waiting one takes nothing', () => {
    const step = { project: '', waiting: false }
    expect(
      heavyNeed([
        { ...step, memory: gib, need: 3 * gib },
        { ...step, memory: gib }
      ])
    ).toBe(3.5 * gib)
    expect(heavyNeed([{ ...step, waiting: true, need: gib }])).toBe(0)
    expect(heavyNeed([{ ...step, memory: gib, need: gib }])).toBe(0)
  })
  it('keeps what other programs were seen to take at once; an agent that opens is no jump', () => {
    const book = roomBook()
    const old = agent('old', -9e5, 200 * mib)
    const fresh = agent('new', 0, 0.2 * gib)
    const look = (at: number, free: number, agents = [old, fresh]) =>
      book.reading(at, agents, pc(free, 20 * gib))
    const jump = () => book.need({}).jump!.wsl! / gib
    look(0, 6 * gib, [old])
    look(3000, 5.8 * gib)
    expect(jump()).toBeCloseTo(0, 5)
    look(6000, 4.3 * gib)
    expect(jump()).toBeCloseTo(1.5, 5)
    // Half an hour later it counts half.
    look(1806000, 4.3 * gib)
    expect(jump()).toBeCloseTo(0.75, 2)
    // A step that takes what was held back for it is no jump either.
    book.heavy = [{ project: '', waiting: false, memory: gib, need: 3 * gib }]
    look(1809000, 4.3 * gib)
    book.heavy = [{ project: '', waiting: false, memory: 3 * gib, need: 3 * gib }]
    look(1812000, 2.3 * gib)
    expect(jump()).toBeLessThan(0.76)
  })
})

describe('Windows and Ubuntu apart', () => {
  beforeEach(() => keepMemory(25))
  it('takes the smaller, and says which one it is', () => {
    expect(fit(pc(4.5 * gib, 20 * gib))).toMatchObject({ room: 4, reason: 'Ubuntu memory' })
    expect(fit(pc(9 * gib, 3.5 * gib))).toMatchObject({ room: 2, reason: 'Windows memory' })
  })
  it('does not charge Windows for what Ubuntu holds already, but never opens the reserve', () => {
    const held = { wslHeld: 4 * gib }
    expect(fit(pc(6.5 * gib, 3 * gib, held)).room).toBe(8)
    // Windows under its reserve: Ubuntu starts still fit in what Ubuntu holds, nothing beyond it.
    expect(fit(pc(6.5 * gib, 2.4 * gib, held)).room).toBe(8)
    expect(fit(pc(6.5 * gib, 2.4 * gib, { wslHeld: 1 * gib })).room).toBe(2)
    expect(fit(pc(6.5 * gib, 2.4 * gib))).toMatchObject({ room: 0, reason: 'Windows memory' })
    // An agent on Windows itself still never opens the reserve.
    expect(fit(pc(6.5 * gib, 2.4 * gib, held), { side: 'own' }).room).toBe(0)
  })
  it('Windows under its reserve, Ubuntu holding enough of its own', () => {
    // Made-up sizes: Windows 2.5 of 32 GB available, Ubuntu 7.5 of 12 GB free with 6.8 GB of it
    // held by Windows already. There is room: an Ubuntu agent costs Windows nothing until Ubuntu
    // outgrows what it holds.
    const c: Computer = {
      at: 0,
      memory: { total: 32e9, free: 2.5e9 },
      windows: { total: 32e9, free: 2.5e9 },
      standby: 2.2e9,
      wsl: { total: 12e9, free: 7.5e9, unused: 0.7e9, cache: 7.1e9 },
      wslHeld: 6.8e9,
      limits: [],
      agents: []
    }
    expect(fit(c, { side: 'ubuntu' }).room).toBeGreaterThan(0)
    expect(fit(c, { side: 'ubuntu', agent: 'codex', peak: 2048 * mib }).room).toBeGreaterThan(0)
    // Windows itself nearly out: a freeze is close, so nothing starts at all.
    expect(fit({ ...c, windows: { total: 32e9, free: 0.6e9 } }, { side: 'ubuntu' }).room).toBe(0)
  })
  it('leaves Ubuntu out for an agent that runs on Windows itself', () => {
    const c = pc(2 * gib, 6.5 * gib)
    expect(fit(c, { side: 'own' })).toMatchObject({ room: 8, reason: 'Windows memory' })
    expect(fit(c, { side: 'ubuntu' }).room).toBe(0)
    expect(spare(c, { side: 'own' })).toHaveLength(1)
  })
  it('a program that eats the memory stops every start, and gives it back', () => {
    const before = fit(pc(6.5 * gib, 20 * gib)).room
    expect(fit(pc(2 * gib, 20 * gib))).toMatchObject({ room: 0 })
    expect(fit(pc(2 * gib, 20 * gib)).why).toMatch(/2.5 GB stays free/)
    expect(fit(pc(6.5 * gib, 20 * gib)).room).toBe(before)
  })
})

describe('disk and limits', () => {
  beforeEach(() => keepMemory(25))
  it('keeps 5 GB of disk free after a new copy', () => {
    const c = pc(9 * gib, 20 * gib, { disk: { total: 500 * gib, free: 7 * gib } })
    expect(fit(c, {}).reason).toBe('Ubuntu memory')
    expect(fit(c, { copy: gib })).toMatchObject({ room: 2, reason: 'disk' })
    expect(fit(c, { copy: 3 * gib }).why).toMatch(/disk space/)
  })
  it('Claude at 0 with OpenAI at 80: no Claude starts, OpenAI does', () => {
    const c = pc(6.5 * gib, 20 * gib, { limits: [limit('Claude', 0), limit('OpenAI', 80)] })
    const book = roomBook()
    expect(fit(c, book.need({ agent: 'claude' }))).toMatchObject({ room: 0, reason: 'limits' })
    expect(fit(c, book.need({ agent: 'codex' })).room).toBe(3)
    expect(assess(c, book.need({})).room).toBe(8)
  })
  it('keeps 15% for the person', () => {
    const at = (left: number) =>
      fit(pc(9 * gib, 20 * gib, { limits: [limit('Claude', left)] }), {
        agent: 'claude',
        keep: 15
      }).why
    expect(at(16)).toBe('')
    expect(at(14)).toBe('The Claude plan has 14% left (5 hours); 15% stays for you.')
  })
  it('pushes nobody on a plan it knows nothing about', () => {
    const c = pc(9 * gib, 20 * gib, {
      limits: [limit('Claude', 60), limit('OpenAI', 60, { stale: true })]
    })
    expect(pushable(c, { agent: 'claude' })).toBe(true)
    expect(pushable(c, { agent: 'codex' })).toBe(false)
    expect(pushable(pc(9 * gib, 20 * gib), { agent: 'claude' })).toBe(false)
  })
  it("counts the person's own most", () => {
    const book = roomBook()
    book.rules.most = 3
    book.reading(0, [agent('a', 0), agent('b', 0)])
    expect(fit(pc(9 * gib, 20 * gib), book.need({}))).toMatchObject({
      room: 1,
      reason: 'your own limit'
    })
  })
})
