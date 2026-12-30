import { describe, expect, it, vi } from 'vitest'

const log: string[] = []
vi.mock('./signals', () => ({
  critical: vi.fn(),
  recorder: () => () => undefined,
  audit: (line: string) => log.push(line)
}))
const reach = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { discover: vi.fn() }
})
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  discover: reach.discover,
  UNREACHABLE: 'unreachable',
  windows: true
}))
import { KEEPS, LOST, ubuntuLink, type Tab } from './ubuntu-link'
import { reconnector } from './reconnect'
import type { Chat, View } from './shared'

const node = (id: string, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent: id === 'Director' ? null : 'Director',
    name: id,
    agent: 'claude',
    state: 'Paused',
    line: '',
    depth: 0,
    messages: [],
    interactive: true,
    ...extra
  }) as unknown as Chat

/** A link whose clock is turned by hand: each wait is written down and passes at once. */
function bench(answers: (call: number) => boolean, nodes: Chat[]) {
  const waits: number[] = []
  let time = 0
  let calls = 0
  let between: (waited: number) => void = () => undefined
  const link = ubuntuLink(
    async (ms) => {
      waits.push(ms)
      time += ms
      between(waits.length)
    },
    () => time
  )
  const launched: string[] = []
  const tab: Tab = {
    view: { board: { nodes, areas: [], run: 'r' }, folder: '/home/demo/garden' } as unknown as View,
    connect: async () => {
      if (!answers(++calls)) {
        throw new Error('no answer')
      }
    },
    launch: (n) => {
      launched.push(n.id)
      n.state = 'Starting'
    },
    update: () => undefined,
    ended: vi.fn()
  }
  return {
    link,
    tab,
    launched,
    waits,
    calls: () => calls,
    during: (f: typeof between) => (between = f),
    pass: (ms: number) => (time += ms)
  }
}
const settled = () => new Promise((r) => setTimeout(r, 5))

describe('a lost Ubuntu connection', () => {
  it('says so, tries with growing pauses, and opens every agent again, once each', async () => {
    const nodes = [node('Director', { cut: true }), node('Site'), node('Data', { cut: true })]
    const b = bench((call) => call > 8, nodes)
    let said = ''
    b.during((i) => i === 3 && (said = `${nodes[1].line}|${b.tab.view.setupNotice}`))
    nodes.forEach((n) => b.link.lost(b.tab, n, 'silent', 'gone'))
    await settled()
    expect(said).toBe(`${LOST}|${LOST}`)
    expect(b.waits.slice(1, 10)).toEqual([
      1000, 2000, 5000, 10000, 20000, 30000, 60000, 60000, 60000
    ])
    expect(b.launched).toEqual(['Director', 'Site', 'Data'])
    expect(b.calls()).toBe(9)
    expect(b.tab.view.setupNotice).toBe('Ubuntu answers again. 3 agents open again.')
    // Nothing is typed for anyone.
    expect(nodes.flatMap((n) => n.queued ?? [])).toEqual([])
    expect(b.tab.ended).not.toHaveBeenCalled()
  })
  it('leaves alone what was paused, removed or continued by hand meanwhile', async () => {
    const nodes = [node('Director'), node('Held'), node('Gone'), node('Started'), node('Site')]
    const b = bench((call) => call > 2, nodes)
    b.during((i) => {
      if (i === 2) {
        nodes[1].held = true
        nodes[2].removed = true
        nodes[3].state = 'Starting'
      }
    })
    nodes.forEach((n) => b.link.lost(b.tab, n, 'silent', 'gone'))
    await settled()
    expect(b.launched).toEqual(['Director', 'Site'])
  })
  it('stops trying when the tab closes', async () => {
    const b = bench(() => false, [node('Director')])
    b.during((i) => i === 5 && b.link.drop(b.tab.view))
    b.link.lost(b.tab, b.tab.view.board.nodes[0], 'silent', 'gone')
    await settled()
    expect(b.calls()).toBe(4)
    expect(b.launched).toEqual([])
  })
  it('takes one killed program for what it is, and several at once for the connection', async () => {
    const one = bench(() => true, [node('Director')])
    one.link.lost(one.tab, one.tab.view.board.nodes[0], 'killed', 'It was killed')
    await settled()
    expect(one.tab.ended).toHaveBeenCalledWith(one.tab.view.board.nodes[0], 'It was killed')
    expect([one.calls(), one.launched]).toEqual([0, []])
    const nodes = [node('Director'), node('Site')]
    const two = bench(() => true, nodes)
    nodes.forEach((n) => two.link.lost(two.tab, n, 'killed', 'It was killed'))
    await settled()
    expect(two.tab.ended).not.toHaveBeenCalled()
    expect(two.launched).toEqual(['Director', 'Site'])
  })
  it('leaves one alone paused when Ubuntu answers, and opens it again when it does not', async () => {
    const one = node('Garden')
    const up = bench(() => true, [one])
    up.link.lost(up.tab, one, 'silent', 'It ended.')
    await settled()
    expect([up.launched, up.calls()]).toEqual([[], 1])
    expect(up.tab.ended).toHaveBeenCalledWith(one, 'It ended.')

    const two = node('Fence')
    const down = bench((call) => call > 1, [two])
    down.link.lost(down.tab, two, 'silent', 'It ended.')
    await settled()
    expect(down.launched).toEqual(['Fence'])
    expect(down.tab.ended).not.toHaveBeenCalled()
  })

  it('gives up on an agent whose connection keeps breaking, and says so', async () => {
    const n = node('Site')
    const b = bench((call) => call % 2 === 0, [node('Director', { state: 'Idle' }), n])
    b.tab.launch = (x) => {
      b.launched.push(x.id)
      b.link.lost(b.tab, x, 'silent', 'gone')
    }
    b.link.lost(b.tab, n, 'silent', 'gone')
    await settled()
    expect(b.launched).toEqual(['Site', 'Site', 'Site'])
    expect(n.line).toBe(KEEPS)
  })
})

describe('one tab', () => {
  const act = () => ({
    connect: vi.fn(async () => undefined),
    launch: vi.fn(),
    update: vi.fn()
  })
  const shared = () => ({ lost: vi.fn(), unreachable: vi.fn(), drop: vi.fn() })
  const view = (extra = {}) =>
    ({
      board: { nodes: [node('Director')], areas: [], run: 'r' },
      folder: '/home/demo/garden',
      wsl: true,
      available: ['claude'],
      ...extra
    }) as unknown as View

  it('takes only an end that can be the connection', () => {
    const s = shared()
    const v = view()
    const r = reconnector(v, act(), true, s)
    const n = v.board.nodes[0]
    n.state = 'Working'
    expect(r.took(n, { failure: 'The program exited with code 0.' }, true)).toBe(false)
    Object.assign(n, { interactive: true, agent: 'claude' })
    expect(r.took(n, { failure: 'gone', gone: 'silent' }, true)).toBe(true)
    expect([n.state, n.cut]).toEqual(['Paused', true])
    expect(s.lost).toHaveBeenCalledTimes(1)
    // A project on the Windows side has nothing to do with Ubuntu.
    const w = view({ folder: 'C:\\garden' })
    expect(
      reconnector(w, act(), true, s).took(w.board.nodes[0], { failure: 'x', gone: 'silent' }, true)
    ).toBe(false)
  })
  it('looks for the programs again when Ubuntu did not answer as the app started', async () => {
    const s = shared()
    const v = view({ available: [], error: 'Check that Ubuntu can access this folder.' })
    const a = act()
    const then = vi.fn()
    expect(reconnector(v, a, true, s).start(then)).toBe(true)
    expect(s.unreachable.mock.calls[0][1]).toBe(then)
    const tab: Tab = s.unreachable.mock.calls[0][0]
    reach.discover.mockRejectedValueOnce(new Error('unreachable'))
    await expect(tab.connect()).rejects.toThrow('unreachable')
    expect(a.connect).not.toHaveBeenCalled()
    // A folder that is gone is no lost connection: it ends the trying.
    reach.discover.mockRejectedValueOnce(new Error('Choose an existing folder inside Ubuntu.'))
    await tab.connect()
    expect(v.error).toBeTruthy()
    reach.discover.mockResolvedValueOnce(v)
    await tab.connect()
    expect(v.error).toBeUndefined()
    expect(a.connect).toHaveBeenCalledTimes(1)
    const fine = shared()
    expect(reconnector(view(), a, true, fine).start(then)).toBe(false)
    expect(fine.unreachable).not.toHaveBeenCalled()
  })
})

it('a tab whose Ubuntu did not answer at the start is brought back once it does', async () => {
  const b = bench((call) => call > 2, [node('Director', { state: 'Starting', coming: 'waits' })])
  const then = vi.fn()
  b.link.unreachable(b.tab, then)
  await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(1), 10_000)
  expect(b.launched).toEqual([])
})
