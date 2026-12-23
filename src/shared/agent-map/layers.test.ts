import { describe, expect, it } from 'vitest'
import {
  attachManager,
  itemCounts,
  itemWords,
  layer,
  resolveModel,
  rowFacts,
  rowMark,
  shortModel,
  rowTime,
  duration,
  sameName
} from './layers'
import { assess, capacity, capacityNote, fit, type Computer } from './resources'

const gib = 1024 ** 3
const mib = 1024 ** 2
const host = (free: number): Computer => ({
  at: 1,
  memory: { total: 32 * gib, free },
  cpu: 10,
  limits: [],
  agents: []
})

describe('map row words', () => {
  it('always has exactly one mark, and waiting for the person is not working', () => {
    const marks = {
      Working: 'working',
      Idle: 'idle',
      Starting: 'idle',
      Waiting: 'idle',
      Stopped: 'idle',
      Paused: 'paused',
      Done: 'done',
      'Waiting for you': 'asks',
      Failed: 'failed',
      'Connection lost': 'failed'
    } as const
    for (const [state, mark] of Object.entries(marks)) {
      expect(rowMark({ state: state as keyof typeof marks })).toBe(mark)
    }
    expect(rowMark({ state: 'Waiting', outgoing: {} })).toBe('working')
    expect(rowMark({ state: 'Waiting', outgoing: { failed: true } })).toBe('asks')
    expect(rowMark({ state: 'Paused', reloading: 'x' })).toBe('working')
  })
  it('writes a time the way the programs do', () => {
    const [s, m, h, d] = [1000, 60000, 3600000, 86400000]
    expect(
      [
        0,
        45 * s,
        12 * m + 5 * s,
        60 * m,
        2 * h + 53 * m + 50 * s,
        173 * m + 50 * s,
        d + 4 * h + 9 * m
      ].map(duration)
    ).toEqual(['0s', '45s', '12m 5s', '1h 0m', '2h 53m', '2h 53m', '1d 4h'])
  })
  it('counts working time only on the timer', () => {
    const now = 100000
    expect(rowTime({ start: 0, worked: 0 }, now)).toBe(0)
    expect(rowTime({ start: 0, worked: 42000 }, now)).toBe(42000)
    expect(rowTime({ start: 0, worked: 42000, workingSince: 90000 }, now)).toBe(52000)
    // A sample row of the drawing has a start and an end only.
    expect(rowTime({ start: 40000, end: 70000 }, now)).toBe(30000)
  })
  it('keeps the model short and never prints "Default"', () => {
    expect(rowFacts({ name: 'A', agent: 'claude', model: 'Opus 5.5' }).model).toBe('Opus 5.5')
    expect(rowFacts({ name: 'A', agent: 'claude', model: 'Default' }).model).toBe('')
    expect(rowFacts({ name: 'A', agent: 'claude', model: '' }).tip).toBe('A')
    expect(rowFacts({ name: 'A', agent: 'claude', model: 'Default' }).tip).toBe('A')
    expect(rowFacts({ name: 'A', agent: 'claude', model: 'Fable 5.2' }).tip).toBe('A · Fable 5.2')
  })
  it('says a model the way people do', () => {
    expect(shortModel('claude-opus-5-5')).toBe('Opus 5.5')
    expect(shortModel('claude-sonnet-5-5-20261001')).toBe('Sonnet 5.5')
    expect(shortModel('claude-fable-5-2[1m]')).toBe('Fable 5.2')
    expect(shortModel('gpt-6.2-sol')).toBe('GPT 6.2 Sol')
    expect(shortModel('gpt-5.4-mini')).toBe('GPT 5.4 Mini')
    expect(shortModel('sonnet')).toBe('Sonnet 5.6')
    for (const unknown of ['', 'default', '<synthetic>']) {
      expect(shortModel(unknown)).toBe('')
    }
  })
  it('resolves the model a helper really runs', () => {
    expect(resolveModel('', 'claude-opus-5-5')).toBe('claude-opus-5-5')
    expect(resolveModel('inherit', 'claude-opus-5-5')).toBe('claude-opus-5-5')
    expect(resolveModel('haiku', 'claude-opus-5-5')).toBe('claude-haiku-5-5')
    expect(resolveModel('claude-opus-4-7', 'claude-opus-5-5')).toBe('claude-opus-4-7')
    expect(resolveModel('', '')).toBe('')
  })
})

describe('the marks of the checklist in words', () => {
  it('counts a section: ready, working, open, without zeros and without what is done', () => {
    const marks = [
      ...Array.from({ length: 15 }, () => 'ready' as const),
      ...Array.from({ length: 3 }, () => 'doing' as const),
      ...Array.from({ length: 8 }, () => 'open' as const),
      'done' as const
    ]
    expect(itemCounts(marks)).toBe('15 ready, 3 working, 8 not started')
    expect(itemCounts(['open', 'ready', 'open'])).toBe('1 ready, 2 not started')
    expect(itemCounts(['doing'])).toBe('1 working')
    expect(itemCounts(['done'])).toBe('')
    expect(itemCounts([])).toBe('')
  })
  it('never calls an item that was begun "Not started"', () => {
    expect(itemWords('open', { state: 'open' })).toBe('Not started')
    expect(itemWords('started', { state: 'doing' })).toBe('Started')
    expect(itemWords('started', { state: 'doing', waits: 'Sam: the price' })).toBe(
      'Started. Waiting: Sam: the price'
    )
    expect(itemCounts(['started', 'open', 'started'])).toBe('2 started, 1 not started')
    expect(itemWords('doing', { state: 'doing' })).toBe('Being worked on')
    expect(itemWords('ready', { state: 'open' })).toBe('Ready')
    expect(itemWords('done', { state: 'done' })).toBe('Done')
  })
})

describe('layers and checklist sections', () => {
  const nodes = [
    { id: 'd', parent: null },
    { id: 'm', parent: 'd' },
    { id: 'w', parent: 'm' },
    { id: 'x', parent: 'w' }
  ]
  it('counts Director 0, manager 1, worker 2, its helper 3', () => {
    expect(nodes.map((n) => layer(nodes, n.id))).toEqual([0, 1, 2, 3])
  })
  it('attaches a manager to the section of the same name, any case, once', () => {
    const areas: { name: string; manager?: string }[] = [{ name: 'Web site' }]
    expect(sameName(' web SITE ', 'Web site')).toBe(true)
    attachManager(areas, [{ id: 'm1' }], { id: 'm1', name: 'web site' })
    expect(areas).toHaveLength(1)
    expect(areas[0].manager).toBe('m1')
    // A live manager keeps its section; a second one of the same name does not steal it.
    attachManager(areas, [{ id: 'm1' }, { id: 'm2' }], { id: 'm2', name: 'Web site' })
    expect(areas[0].manager).toBe('m1')
    // A section whose manager left is taken over.
    attachManager(areas, [{ id: 'm1', archived: true }, { id: 'm2' }], {
      id: 'm2',
      name: 'Web site'
    })
    expect(areas[0].manager).toBe('m2')
  })
})

describe('memory guard', () => {
  const run = (free: number, started = 0) => {
    const r = assess(host(free))
    return { refuse: capacity(r, started), note: capacityNote(r, started) }
  }
  it('lets a new agent start with 5 GB free', () => {
    expect(run(5 * gib)).toEqual({ refuse: '', note: '' })
  })
  it('only warns between 700 MB and 1.5 GB', () => {
    expect(run(1.2 * gib).refuse).toBe('')
    expect(run(1.2 * gib).note).not.toBe('')
  })
  it('refuses below 700 MB', () => {
    expect(run(600 * mib).refuse).toMatch(/free memory/)
  })
  it('counts agents started since the last reading', () => {
    expect(run(1.2 * gib, 2).refuse).toMatch(/free memory/)
  })
  it('lets a person use the reserve, but never an agent', () => {
    // 1 GB stays free in both, and one agent is taken to need 500.
    const pc = (free: number) =>
      assess({
        ...host(free),
        windows: { total: 32 * gib, free },
        wsl: { total: 12 * gib, free: 8 * gib }
      })
    expect(pc(5 * gib).room).toBe(8)
    expect(pc(5 * gib).summary).toMatch(/^Room for \d+ more agents/)
    expect(fit(pc(5 * gib)).why).toBe('')
    expect(fit(pc(0.9 * gib)).why).toMatch(/free Windows memory/)
    expect(capacity(pc(0.9 * gib))).toBe('')
    expect(pc(0.9 * gib).room).toBe(0)
  })
  it('counts the tightest of Windows and Ubuntu memory', () => {
    const r = assess({ ...host(8 * gib), wsl: { total: 12 * gib, free: 500 * mib } })
    expect(capacity(r)).toMatch(/free memory/)
    expect(r.room).toBe(0)
  })
})

describe('the limit of the plan the agent will use', () => {
  const limit = (account: string, window: string, left: number, more = {}) => ({
    account,
    window,
    left,
    reset: 1000,
    at: 1,
    stale: false,
    ...more
  })
  const ask = (limits: Computer['limits'], agent: string, model = '', keep = 5) =>
    fit({ ...host(20 * gib), limits }, { agent, model, keep }).why
  it('never waits for a plan when the person keeps no share', () => {
    const empty = [limit('Claude', '5 hours', 0), limit('OpenAI', 'This week', 0)]
    expect(['claude', 'codex', ''].map((agent) => ask(empty, agent, '', 0))).toEqual(['', '', ''])
  })
  it('refuses Claude at 0 although OpenAI has 80 left, and starts OpenAI', () => {
    const limits = [limit('Claude', '5 hours', 0), limit('OpenAI', 'This week', 80)]
    expect(ask(limits, 'claude')).toBe('No usage left on the Claude plan (5 hours).')
    expect(ask(limits, 'codex')).toBe('')
  })
  it('looks at the tightest window of that plan', () => {
    const limits = [limit('Claude', '5 hours', 90), limit('Claude', 'This week', 0)]
    expect(ask(limits, 'claude')).toMatch(/This week/)
  })
  it('counts the window of one model only for that model', () => {
    const limits = [limit('Claude', 'This week', 60), limit('Claude', 'This week, Fable', 0)]
    expect(ask(limits, 'claude', 'claude-fable-5-2')).toMatch(/Fable/)
    expect(ask(limits, 'claude', 'claude-opus-5-5')).toBe('')
  })
  it('keeps an empty window empty until it starts again, however old the number is', () => {
    expect(ask([limit('Claude', '5 hours', 0, { stale: true })], 'claude')).not.toBe('')
    expect(ask([limit('Claude', '5 hours', 0, { stale: true, reset: 0.5 })], 'claude')).toBe('')
  })
})
