// After any restart an agent with open work is told to go on, also one that stood at its prompt
// because it had been told to rest. Once each; the paused, stopped and finished stay as they are.
import { describe, expect, it, vi } from 'vitest'
import { node } from './comeback-fixture'
import { expectAll } from './comeback'
import { CONTINUE, wake, paused } from './resume'
import { beginHold, setHold } from './go-hold'
import { rest } from './setup'
import type { Chat, View } from './shared'

const open = { state: 'open' as const, at: 1 }
function board(nodes: Chat[], areas: View['board']['areas'] = []) {
  return {
    board: { nodes, areas, run: 'r' },
    folder: '',
    available: [],
    roles: {},
    theme: 'system'
  } as unknown as View
}
const agent = (id: string, more: Partial<Chat> = {}) =>
  node(id, more.parent === undefined ? 'd' : more.parent, { depth: 1, kept: false, ...more })
const host = () => ({ launch: vi.fn(), say: vi.fn() })

/** The app starts on this board: cleanup, then everyone it paused is opened. */
function restart(view: View) {
  rest(view)
  expectAll(view)
  wake(view.board.nodes.filter((n) => n.coming === 'waits'), host(), vi.fn())
}
const goes = (n: Chat) => (n.queued ?? []).filter((q) => q.text === CONTINUE).length

describe('open work goes on after a restart', () => {
  it('tells a resting helper and its manager to go on, once', () => {
    const view = board([
      agent('d', { parent: null, depth: 0 }),
      agent('m', { kept: true }),
      agent('h', { parent: 'm', depth: 2, task: open })
    ])
    restart(view)
    expect(view.board.nodes.map(goes)).toEqual([0, 1, 1])
    // Killed before the words went in, started again: still one each.
    restart(view)
    expect(view.board.nodes.map(goes)).toEqual([0, 1, 1])
  })

  it('tells them again after a later restart, the words having gone in', () => {
    const view = board([agent('d', { parent: null, depth: 0 }), agent('h', { task: open })])
    restart(view)
    const h = view.board.nodes[1]
    h.queued = undefined
    h.state = 'Idle'
    restart(view)
    expect(goes(h)).toBe(1)
  })

  it('tells a manager with its own row in work', () => {
    const view = board(
      [agent('d', { parent: null, depth: 0 }), agent('m', { kept: true })],
      [{ id: 'a', name: 'A', checks: [{ id: 'c', text: 't', state: 'doing', assignee: 'm' }] }] as View['board']['areas']
    )
    restart(view)
    expect(goes(view.board.nodes[1])).toBe(1)
  })

  it('leaves the paused, the stopped, the finished and the idle manager alone', () => {
    const view = board([
      agent('d', { parent: null, depth: 0 }),
      agent('held', { task: open, held: true, state: 'Paused' }),
      agent('stopped', { task: open, state: 'Stopped' }),
      agent('handed', { task: { state: 'handed in', at: 1 } }),
      agent('idle', { kept: true })
    ])
    restart(view)
    expect(view.board.nodes.map(goes)).toEqual([0, 0, 0, 0, 0])
    expect(paused(view.board.nodes).map((n) => n.id)).not.toContain('held')
  })
})

describe('a hold over planned restarts', () => {
  const team = () =>
    board([agent('d', { parent: null, depth: 0 }), agent('a', { task: open }), agent('b', { task: open })])
  /** As restart(), with the hold looked at, and the agents then standing at their prompts. */
  function start(view: View) {
    rest(view)
    beginHold(view, vi.fn())
    expectAll(view)
    wake(view.board.nodes.filter((n) => n.coming === 'waits'), host(), vi.fn())
    view.board.nodes.forEach((n) => Object.assign(n, { state: 'Idle', coming: undefined }))
  }
  const all = (view: View) => view.board.nodes.map(goes)

  it('sends nothing after the first reopening and once with the second', () => {
    vi.useFakeTimers()
    const view = team()
    setHold(view, 10)
    start(view)
    expect(all(view)).toEqual([0, 0, 0])
    start(view)
    expect(all(view)).toEqual([0, 1, 1])
    vi.advanceTimersByTime(20 * 60000)
    expect(all(view)).toEqual([0, 1, 1])
    vi.useRealTimers()
  })

  it('sends once when the time is up and no second closing comes, one after another', () => {
    vi.useFakeTimers()
    const view = team()
    setHold(view, 10)
    start(view)
    vi.advanceTimersByTime(10 * 60000 - 1)
    expect(all(view)).toEqual([0, 0, 0])
    // The first at once, the next some seconds later.
    vi.advanceTimersByTime(2)
    expect(all(view)).toEqual([0, 1, 0])
    vi.advanceTimersByTime(3000)
    expect(all(view)).toEqual([0, 1, 1])
    vi.useRealTimers()
  })

  it('takes a broken, old or too long hold as none', () => {
    for (const goHold of [{ until: NaN }, { until: Date.now() - 1 }, { until: Date.now() + 60 * 60000 }, {}]) {
      const view = team()
      view.goHold = goHold as View['goHold']
      start(view)
      expect(all(view)).toEqual([0, 1, 1])
    }
    expect(() => setHold(team(), 16)).toThrow()
  })

  it('tells a manager whose rows are all open but had been begun', () => {
    const view = board(
      [agent('d', { parent: null, depth: 0 }), agent('m', { kept: true })],
      [{ id: 'a', name: 'A', manager: 'm', checks: [{ id: 'c', text: 't', state: 'open', started: 1 }] }] as View['board']['areas']
    )
    restart(view)
    expect(goes(view.board.nodes[1])).toBe(1)
  })
})
