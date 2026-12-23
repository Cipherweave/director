import { describe, expect, it } from 'vitest'
import {
  assess,
  fit,
  keepMemory,
  spare,
  type AgentLoad,
  type Computer
} from '../shared/agent-map/resources'
import {
  HEAVY_COST,
  APART,
  GROWING,
  learn,
  nextStart,
  noSizes,
  place,
  processor,
  pushable,
  readSizes,
  roomBook,
  typical
} from './room'

const gib = 1024 ** 3
const mib = 1024 ** 2
/** This PC: Ubuntu with 10 GB inside Windows with 24. */
const pc = (ubuntu: number, windows: number, more: Partial<Computer> = {}): Computer => ({
  at: 0,
  memory: { total: 10 * gib, free: ubuntu },
  wsl: { total: 10 * gib, free: ubuntu },
  windows: { total: 24 * gib, free: windows },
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

describe('starts that have not grown yet', () => {
  it('keeps 2.75 GB free for one Codex start', () => {
    const need = roomBook().need({ agent: 'codex' }, 0)
    expect(need.peak).toBe(2.75 * gib)
    // 10 GB Ubuntu keeps 2.5 GB for the person.
    expect(fit(pc(5.2 * gib, 20 * gib), need).room).toBe(0)
    expect(fit(pc(5.3 * gib, 20 * gib), need).room).toBeGreaterThan(0)
  })
  it('ten quick starts never spend the same memory', () => {
    // 5 GB above the reserve at 500 MB each: ten, and not one more, all within one reading.
    const book = roomBook()
    const c = pc(7.5 * gib, 20 * gib)
    const who = { side: 'ubuntu' as const }
    let started = 0
    for (let i = 0; i < 14; i++) {
      if (!fit(c, book.need(who, i)).why) {
        book.start(who, i)
        started++
      }
    }
    expect(started).toBe(10)
    // The next reading: all ten run, still small. Their place stays taken, and only once.
    const small = Array.from({ length: 10 }, (_, i) => agent(`a${i}`, 100, 100 * mib))
    book.reading(1000, small)
    expect(book.flying()).toBe(0)
    const grown = pc(7.5 * gib - 1000 * mib, 20 * gib)
    expect(fit(grown, book.need(who, 1000)).room).toBe(0)
    // Settled at 300 MB: what they hold is in the reading, nothing more is kept for them.
    const now = pc(7.5 * gib - 3000 * mib, 20 * gib)
    book.reading(
      GROWING + 100,
      Array.from({ length: 10 }, (_, i) => agent(`a${i}`, 100, 300 * mib))
    )
    expect(fit(now, book.need(who, GROWING + 100)).room).toBe(4)
  })
  it('works without any memory of the agents: their place is given back as they age', () => {
    const book = roomBook()
    const who = { side: 'ubuntu' as const }
    for (let i = 0; i < 10; i++) {
      book.start(who, 0)
    }
    const c = pc(7.5 * gib, 20 * gib)
    const unknown = Array.from({ length: 10 }, (_, i) => agent(`a${i}`, 100))
    book.reading(100, unknown)
    expect(fit(c, book.need(who, 100)).room).toBe(0)
    expect(fit(c, book.need(who, 100 + GROWING / 2)).room).toBe(5)
    expect(fit(c, book.need(who, 100 + GROWING)).room).toBe(10)
  })
  it('never takes the same program for two starts, and forgets one that never came', () => {
    const book = roomBook()
    book.start({}, 0)
    book.start({}, 10)
    book.reading(100, [agent('a', 100)])
    expect(book.flying()).toBe(1)
    book.reading(200, [agent('a', 100)])
    expect(book.flying()).toBe(1)
    book.reading(70000, [agent('a', 100)])
    expect(book.flying()).toBe(0)
  })
  it('gives the place back when a start fails', () => {
    const book = roomBook()
    const slot = book.start({}, 0, 77)
    book.release(undefined)
    expect(book.flying()).toBe(1)
    book.release(slot)
    expect(book.flying()).toBe(0)
    book.start({}, 0, 77)
    book.release(77)
    expect(book.flying()).toBe(0)
  })
})

describe('learned sizes', () => {
  it('starts careful, then takes the middle of the last thirty, per project', () => {
    let sizes = noSizes()
    expect(typical(sizes, 'agents', 'p').size).toBe(500 * mib)
    sizes = learn(sizes, 'agents', 'p', 300 * mib)
    expect(typical(sizes, 'agents', 'p').size).toBe(500 * mib)
    for (const n of [280, 310, 320, 900]) {
      sizes = learn(sizes, 'agents', 'p', n * mib)
    }
    expect(typical(sizes, 'agents', 'p')).toEqual({ size: 310 * mib, peak: 900 * mib, seen: 5 })
    expect(typical(sizes, 'agents', 'other').size).toBe(500 * mib)
    for (let i = 0; i < 40; i++) {
      sizes = learn(sizes, 'agents', 'p', 700 * mib)
    }
    expect(typical(sizes, 'agents', 'p')).toEqual({ size: 700 * mib, peak: 700 * mib, seen: 30 })
  })
  it('learns the most an agent took, once it ended, and not from a short or unmeasured one', () => {
    const book = roomBook()
    book.project = () => 'p'
    book.reading(0, [agent('long', 0, 400 * mib), agent('short', 0, 90 * mib), agent('blind', 0)])
    expect(book.reading(60000, [agent('long', 0, 800 * mib), agent('blind', 0)])).toBe(false)
    book.reading(GROWING, [agent('long', 0, 350 * mib), agent('blind', 0)])
    expect(book.runs.get('long')).toMatchObject({ memory: 350 * mib, high: 800 * mib })
    expect(book.reading(GROWING + 1, [])).toBe(true)
    expect(book.sizes.agents).toEqual({ p: [800 * mib] })
  })
  it('reads saved sizes and leaves out what is not one', () => {
    const saved = learn(noSizes(), 'agents', '/work', 5)
    expect(readSizes(JSON.stringify(saved))).toEqual(saved)
    expect(readSizes('{"agents":{"a":[1,"x",-2,null],"b":7},"heavy":null}')).toEqual({
      agents: { a: [1] },
      heavy: {}
    })
    expect(readSizes('broken')).toEqual(noSizes())
  })
  it('keeps room for what a running heavy step still takes, else for the largest waiting one', () => {
    const book = roomBook()
    book.heavy = [
      { project: '', waiting: true },
      { project: '', waiting: true },
      { project: '', waiting: false, memory: 2 * gib }
    ]
    expect(book.need({}, 0).heavy).toBe(HEAVY_COST - 2 * gib)
    book.heavy = book.heavy.slice(0, 2)
    expect(book.need({}, 0).heavy).toBe(HEAVY_COST)
  })
})

describe('Windows and Ubuntu apart', () => {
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
  it('the reading of 2026-12-21 13:43: Windows under its reserve, Ubuntu holding 6 GB', () => {
    // Windows 1.99 of 25.6 GB available (standby 1.76), Ubuntu 6.62 of 10.4 GB free with 5.98 GB
    // of it held by Windows already. It said "Room for 0 more agents · Windows memory" although
    // an Ubuntu agent costs Windows nothing until Ubuntu outgrows what it holds.
    const c: Computer = {
      at: 0,
      memory: { total: 25.58e9, free: 1.987e9 },
      windows: { total: 25.58e9, free: 1.987e9 },
      standby: 1.755e9,
      wsl: { total: 10.43e9, free: 6.618e9, unused: 0.641e9, cache: 6.294e9 },
      wslHeld: 5.977e9,
      limits: [],
      agents: []
    }
    expect(fit(c, { side: 'ubuntu' }).room).toBeGreaterThan(0)
    expect(fit(c, { side: 'ubuntu', agent: 'codex', peak: 2048 * mib }).room).toBeGreaterThan(0)
    // Windows itself nearly out: a freeze is close, so nothing starts at all.
    expect(fit({ ...c, windows: { total: 25.58e9, free: 0.6e9 } }, { side: 'ubuntu' }).room).toBe(0)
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

describe('processor, disk and limits', () => {
  it('one peak stops nothing; a full minute over 85% does; one calm reading ends it', () => {
    const busy = processor()
    expect(busy(0, 100)).toBe(false)
    expect(busy(10000, 20)).toBe(false)
    for (let t = 20000; t < 80000; t += 10000) {
      expect(busy(t, 97)).toBe(false)
    }
    expect(busy(80000, 97)).toBe(true)
    // No number this time: the last ones stand for a moment.
    expect(busy(85000)).toBe(true)
    expect(busy(90000, 60)).toBe(false)
  })
  it('two peaks with nothing read between them are not a full minute', () => {
    const busy = processor()
    busy(0, 99)
    expect(busy(90000, 99)).toBe(false)
  })
  it('a peak in the reading does not change the room of the book', () => {
    const book = roomBook()
    book.reading(0, [], 100)
    expect(fit(pc(6.5 * gib, 20 * gib, { cpu: 100 }), book.need({}, 0)).room).toBe(8)
  })
  it('keeps 5 GB of disk free after a new copy', () => {
    const c = pc(9 * gib, 20 * gib, { disk: { total: 500 * gib, free: 7 * gib } })
    expect(fit(c, {}).reason).toBe('Ubuntu memory')
    expect(fit(c, { copy: gib })).toMatchObject({ room: 2, reason: 'disk' })
    expect(fit(c, { copy: 3 * gib }).why).toMatch(/disk space/)
  })
  it('Claude at 0 with OpenAI at 80: no Claude starts, OpenAI does', () => {
    const c = pc(6.5 * gib, 20 * gib, { limits: [limit('Claude', 0), limit('OpenAI', 80)] })
    const book = roomBook()
    expect(fit(c, book.need({ agent: 'claude' }, 0))).toMatchObject({ room: 0, reason: 'limits' })
    expect(fit(c, book.need({ agent: 'codex' }, 0)).room).toBe(3)
    expect(assess(c, book.need({}, 0)).room).toBe(8)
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
    expect(fit(pc(9 * gib, 20 * gib), book.need({}, GROWING))).toMatchObject({
      room: 1,
      reason: 'your own limit'
    })
  })
})

describe('the queue', () => {
  const queue = [
    { id: 'b', at: 2, why: '' },
    { id: 'a', at: 1, why: 'No usage left on the Claude plan (5 hours).' },
    { id: 'c', at: 3, why: '' }
  ]
  it('starts the oldest one nothing stops, ten seconds apart', () => {
    expect(nextStart(queue, 0, APART - 1)).toBeUndefined()
    expect(nextStart(queue, 0, APART)?.id).toBe('b')
    expect(nextStart(queue.slice(1, 2), 0, APART)).toBeUndefined()
  })
  it('says the place and the reason', () => {
    expect(place(queue, 'a')).toBe(
      'Waiting for room, 1 of 3. No usage left on the Claude plan (5 hours).'
    )
    expect(place(queue, 'gone')).toBe('')
  })
})

describe('agents that have settled', () => {
  // The reading of 2026-12-21: Windows 8.27 of 25.6 GB free (standby 7.36), Ubuntu 8.39 of
  // 10.4 GB free, 1 GB of it held by Windows already, processor 9%. Eight agents had run for an
  // hour at 120 to 230 MB each, and this project's saved sizes were the real ones of that day.
  const reading = (): Computer => ({
    at: 3600000,
    cpu: 9,
    memory: { total: 25.6 * gib, free: 8.27 * gib },
    windows: { total: 25.6 * gib, free: 8.27 * gib },
    standby: 7.36 * gib,
    wsl: { total: 10.4 * gib, free: 8.39 * gib },
    wslHeld: 1 * gib,
    limits: [],
    agents: []
  })
  const book = () => {
    const b = roomBook()
    b.project = () => 'p'
    for (const n of [937, 1800, 2288, 2242, 819, 3844, 743, 376, 248, 113]) {
      b.sizes = learn(b.sizes, 'agents', 'p', n * mib)
    }
    const sizes = [230, 210, 190, 170, 150, 130, 125, 120]
    b.reading(
      3600000,
      sizes.map((m, i) => agent(`a${i}`, 0, m * mib))
    )
    return b
  }
  it('counts the memory that is free, not the most each agent ever took', () => {
    const b = book()
    const who = { project: 'p', side: 'ubuntu' as const }
    // Ubuntu: 8.39 - 2.6 GB kept = 5.79 GB, at 500 MB a start: eleven.
    expect(fit(reading(), b.need(who, 3600000))).toMatchObject({ room: 11, reason: 'Ubuntu memory' })
    // Codex starts with a 2.75 GB peak first.
    expect(fit(reading(), b.need({ ...who, agent: 'codex' }, 3600000)).room).toBe(7)
    expect(spare(reading(), b.need(who, 3600000))).toEqual([
      { name: 'Ubuntu memory', bytes: 8.39 * gib - 2.6 * gib },
      { name: 'Windows memory', bytes: 8.27 * gib - 2.6 * gib + gib }
    ])
  })
  it('still keeps room for agents that are young', () => {
    const b = book()
    b.reading(3600000, [
      ...[...b.runs.keys()].map((id) => agent(id, 0, 125 * mib)),
      agent('new', 3600000, 100 * mib)
    ])
    const need = b.need({ project: 'p', side: 'ubuntu' }, 3600000)
    expect(need.growth?.ubuntu).toBe((500 - 100) * mib)
  })
  it('live 2026-12-21: five idle agents 160 s old leave room for several more, not zero', () => {
    // The 22 sizes in the live agent-sizes.json (median 1.25 GB, the most any agent ever took).
    const live = [
      982279168, 1887485952, 2399163392, 2350999552, 858802176, 4030303232, 779322368, 394139648,
      259678208, 118183936, 449979392, 351127552, 146761728, 2439430144, 722387968, 3123183616,
      2464012288, 1447176192, 3082902528, 1055923200, 2473622528, 2669345792
    ]
    let sizes = noSizes()
    for (const n of live) {
      sizes = learn(sizes, 'agents', 'p', n)
    }
    const book = roomBook(sizes)
    book.project = () => 'p'
    const idle = [195, 189, 184, 114, 109].map((m, i) => agent(`a${i}`, 1000, m * mib))
    book.reading(1000 + 160000, idle)
    // Ubuntu 6.9 of 10.4 GB free, Windows 5.2 free, the person keeps 5% free.
    keepMemory(5)
    try {
      const c = pc(6.9 * gib, 5.2 * gib, {
        memory: { total: 10.4 * gib, free: 6.9 * gib },
        wsl: { total: 10.4 * gib, free: 6.9 * gib }
      })
      const got = fit(c, book.need({ project: 'p', side: 'ubuntu' }, 1000 + 160000))
      expect(got.room).toBeGreaterThanOrEqual(3)
    } finally {
      keepMemory(undefined)
    }
  })
})

describe('agents just opened', () => {
  // Made-up sizes: each agent's highest use, builds and tests included
  // (middle 2,450 MB). Six agents of 0.1 to 0.3 GB then left room 0 with 8.7 GB free.
  const highs = [
    2474, 784, 2352, 2138, 2338, 2685, 2854, 2727, 2731, 2948, 2652, 2518, 2307, 2763, 2846, 2171,
    2363, 2373, 2287, 2348, 2753, 490, 2933, 948, 2814, 2682, 2554, 1099, 762, 2425
  ]
  const saved = () =>
    highs.reduce((all, n) => learn(all, 'agents', 'p', n * mib), noSizes())
  const who = { project: 'p', side: 'ubuntu' as const }
  const young = () => {
    const book = roomBook(readSizes(JSON.stringify(saved())))
    book.project = () => 'p'
    book.reading(
      1000,
      Array.from({ length: 6 }, (_, i) => agent(`a${i}`, 1000, 300 * mib))
    )
    return book
  }
  it('are charged what agents hold after opening, not the most one ever took', () => {
    const book = young()
    expect(book.need(who, 1000).growth?.ubuntu).toBe(6 * 200 * mib)
    book.start(who, 1000)
    expect(book.need(who, 1000).growth?.ubuntu).toBe(6 * 200 * mib + 500 * mib)
    expect(book.need(who, 1000).size).toBe(500 * mib)
  })
  it('leave room for more beside them', () => {
    keepMemory(5)
    try {
      // 6.9 of 9.7 GB free beside six young agents.
      const c = pc(6.9 * gib, 8 * gib, { wsl: { total: 9.7 * gib, free: 6.9 * gib } })
      expect(fit(c, young().need({ ...who, agent: 'claude' }, 1000)).room).toBeGreaterThanOrEqual(8)
    } finally {
      keepMemory(undefined)
    }
  })
  it('keep 2.75 GB for a Codex on its way, marked as starting or not, not for a native helper', () => {
    const book = roomBook()
    book.start({ agent: 'codex', id: 'x' }, 0)
    book.start({ agent: 'codex', id: 'native:y' }, 0)
    expect(book.need({}, 0).growth?.own).toBe((2816 + 500) * mib)
  })
  it('let 4 and 5 Codex started by hand all open: they do not wait for each other', () => {
    keepMemory(5)
    try {
      for (const free of [8.3 * gib, 6.1 * gib]) {
        for (const count of [4, 5]) {
          const book = roomBook()
          const ids = Array.from({ length: count }, (_, i) => `c${i}`)
          for (const id of ids) {
            book.start({ ...who, agent: 'codex', id }, 0)
          }
          const c = pc(free, 16 * gib, { wsl: { total: 9.7 * gib, free } })
          for (const id of ids) {
            expect(fit(c, book.need({ ...who, agent: 'codex', id }, 0)).room).toBeGreaterThan(0)
          }
        }
      }
    } finally {
      keepMemory(undefined)
    }
  })
  it('keep its own 2.75 GB for a Codex marked as starting, also beside another Codex', () => {
    const book = roomBook()
    book.start({ ...who, agent: 'codex', id: 'm' }, 0)
    book.peak('m', who)
    book.start({ ...who, agent: 'codex', id: 'u' }, 0)
    const next = { ...who, agent: 'codex', id: 'next' }
    expect(book.need(next, 0).growth?.ubuntu).toBe((2816 + 500) * mib)
    expect(book.need({ ...who, agent: 'claude' }, 0).growth?.ubuntu).toBe(2 * 2816 * mib)
  })
  it("keep free only the person's own share and one agent's 500 MB", () => {
    keepMemory(5)
    try {
      const book = young()
      book.reading(
        1000 + GROWING,
        Array.from({ length: 6 }, (_, i) => agent(`a${i}`, 1000, 300 * mib))
      )
      // 5% of 9.7 GB is under the least share, 512 MB.
      const c = pc(1012 * mib, 8 * gib, { wsl: { total: 9.7 * gib, free: 1012 * mib } })
      expect(fit(c, book.need({ ...who, agent: 'claude' }, 1000 + GROWING)).room).toBe(1)
    } finally {
      keepMemory(undefined)
    }
  })
  it('still leave the saved file readable and written as before', () => {
    const book = young()
    book.reading(1000 + GROWING, [agent('a0', 1000, 300 * mib)])
    expect(book.reading(1001 + GROWING, [])).toBe(true)
    expect(book.sizes.agents.p).toHaveLength(30)
    expect(book.sizes.agents.p.at(-1)).toBe(300 * mib)
  })
})
