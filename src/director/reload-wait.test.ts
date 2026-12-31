import { describe, expect, it, vi } from 'vitest'
import {
  batchWorkingHelpers,
  holding,
  holdingText,
  holds,
  interrupted,
  openHelpers,
  reloadGate,
  sessionHelpers,
  workingHelpers
} from './reload-wait'
import { BoardIndex } from './board-index'
import { waitsFor } from './waits-for'
import type { Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({ id, parent, name: id, state: 'Idle', messages: [], ...extra }) as Chat

function setup() {
  const director = node('d', null, { ready: true, interactive: true })
  const sub = node('sub', 'd', { observed: 'a1', state: 'Working' })
  const inner = node('inner', 'sub', { observed: 'a2', state: 'Working' })
  const task = node('task', 'd', { observed: 'bg-1', state: 'Working', helper: 'Process' })
  // A manager Director runs itself is its own session: a reload of the Director never stops it.
  const manager = node('manager', 'd', { state: 'Working', kept: true })
  const view = {
    board: { nodes: [director, sub, inner, task, manager], areas: [] }
  } as unknown as View
  const reload = vi.fn()
  const gate = reloadGate(
    view,
    reload,
    (n) => n.state === 'Working' || !n.ready,
    () => undefined
  )
  return { director, sub, inner, task, manager, view, reload, gate }
}

describe('reload never cuts off working helpers', () => {
  it('counts what lives inside the session: its sub agents at any depth and its background tasks', () => {
    const { view, director, manager } = setup()
    expect(workingHelpers(view.board.nodes, director).map((n) => n.id)).toEqual([
      'sub',
      'inner',
      'task'
    ])
    expect(workingHelpers(view.board.nodes, manager)).toEqual([])
  })
  it('says what it waits for', () => {
    const { sub, inner } = setup()
    expect(holdingText({ helpers: [sub, inner], step: undefined })).toBe(
      '2 helpers are still working'
    )
    expect(holdingText({ helpers: [sub], step: undefined })).toBe('1 helper is still working')
    expect(holdingText({ helpers: [], step: { name: 'pytest', waiting: false } })).toBe(
      'pytest is still running'
    )
    expect(holdingText({ helpers: [], step: { name: 'pytest', waiting: true } })).toBe(
      'pytest is still waiting for memory'
    )
  })
  it('does not wait for its other commands: a watch never ends', () => {
    const { director, sub, inner, task, view, reload, gate } = setup()
    sub.state = inner.state = 'Done'
    expect(task.state).toBe('Working')
    expect(holds(holding(view.board.nodes, director))).toBe(false)
    expect(gate.request(director)).toEqual({ waiting: false, helpers: 0 })
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('waits for a heavy build or test, and a force does not', () => {
    const { director, sub, inner, reload, gate } = setup()
    sub.state = inner.state = 'Done'
    director.step = { name: 'pytest', waiting: false }
    expect(gate.request(director)).toEqual({ waiting: true, helpers: 0, step: 'pytest' })
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    director.step = undefined
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
    director.step = { name: 'pytest', waiting: false }
    expect(gate.request(director, 'now')).toEqual({ waiting: false, helpers: 0 })
    expect(reload).toHaveBeenCalledTimes(2)
  })
  it('waits by default: the old session keeps running until the last helper has finished', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    expect(gate.request(director)).toEqual({ waiting: true, helpers: 2 })
    expect(director.reloadWhenFree).toBe(true)
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    sub.state = 'Done'
    task.state = 'Done'
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    inner.state = 'Done'
    // The helpers are done but the session itself is mid turn: still not now.
    director.state = 'Working'
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    director.state = 'Idle'
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(director.reloadWhenFree).toBeUndefined()
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('reloads at once when no helper is working', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    for (const n of [sub, inner, task]) {
      n.state = 'Done'
    }
    expect(gate.request(director)).toEqual({ waiting: false, helpers: 0 })
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('stops them only when the person chose "Reload now and stop them"', () => {
    const { director, reload, gate } = setup()
    expect(gate.request(director, 'wait').waiting).toBe(true)
    expect(reload).not.toHaveBeenCalled()
    expect(gate.request(director, 'now')).toEqual({ waiting: false, helpers: 2 })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(director.reloadWhenFree).toBeUndefined()
  })
  it('mid turn it waits for the turn to end, and says it is waiting', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    for (const n of [sub, inner, task]) {
      n.state = 'Done'
    }
    director.state = 'Working'
    expect(gate.request(director)).toEqual({ waiting: true, helpers: 0 })
    expect(director.reloadWhenFree).toBe(true)
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    director.state = 'Idle'
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('after "stop them" mid turn it waits for the turn only, not for the helpers', () => {
    const { director, reload, gate } = setup()
    director.state = 'Working'
    expect(gate.request(director, 'now').waiting).toBe(true)
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    director.state = 'Idle'
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('lets the person cancel the wait', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    gate.request(director)
    gate.request(director, 'cancel')
    for (const n of [sub, inner, task]) {
      n.state = 'Done'
    }
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
  })
  it('says on the row why an interrupted one waits, and a click cancels it', () => {
    const { director, sub, inner, task, view, reload, gate } = setup()
    for (const n of [sub, inner, task]) {
      n.state = 'Done'
    }
    director.state = 'Working'
    interrupted(director, Date.now())
    expect(waitsFor(view.board, director)).toEqual({
      short: 'Waits to reload',
      why: 'Reload waits: new work, such as a report, came in while it ran. It begins again when this chat is quiet'
    })
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    gate.request(director, 'cancel')
    expect(waitsFor(view.board, director)?.short).not.toBe('Waits to reload')
    director.state = 'Idle'
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    expect(director.reloadAgain).toBeUndefined()
  })
  it('begins an interrupted one again once the chat is quiet, and stops after ten minutes', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    // Helpers that work now were not meant by an earlier "stop them": they are waited for.
    interrupted(director, Date.now())
    gate.tick()
    expect(reload).not.toHaveBeenCalled()
    for (const n of [sub, inner, task]) {
      n.state = 'Done'
    }
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(director.reloadAgain?.times).toBe(1)
    interrupted(director, 0)
    director.reloadAgain!.since = Date.now() - 600001
    gate.tick()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(director.reloadWhenFree).toBeUndefined()
    expect(director.reloadError).toMatch(
      /^Not reloaded\. .*for ten minutes this chat was not quiet/
    )
  })
  it('reports a reload that could not start instead of losing it silently', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    reload.mockImplementation(() => {
      throw new Error('Finish this turn before reloading.')
    })
    gate.request(director)
    for (const n of [sub, inner, task]) {
      n.state = 'Done'
    }
    gate.tick()
    expect(director.reloadError).toBe(
      'Not reloaded. Finish this turn before reloading. This chat goes on as it was.'
    )
  })
})

describe('closing every agent of a board', () => {
  type Row = Parameters<typeof sessionHelpers>[0][number]
  let seed = 11
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below

  it('finds the same open helpers in the short list as on the whole board', () => {
    let found = 0
    for (let round = 0; round < 300; round++) {
      const nodes: Row[] = Array.from({ length: 40 }, (_, i) => ({
        // Now and then an id stands there twice, and a parent is missing or comes later.
        id: `n${random(12) ? i : random(40)}`,
        parent: random(8) ? `n${random(random(6) ? Math.max(i, 1) : 44)}` : null,
        observed: random(4) ? 'x' : undefined,
        state: 'Working',
        archived: random(3) > 0,
        retired: false
      }))
      const short = openHelpers(nodes)
      for (const n of nodes) {
        const open = (list: Row[]) => sessionHelpers(list, n).filter((x) => !x.archived)
        expect(open(short)).toEqual(open(nodes))
        found += open(short).length
      }
    }
    expect(found).toBeGreaterThan(1000)
  })

  it('goes through a long used board once, not once for each agent', () => {
    let reads = 0
    const nodes = Array.from({ length: 5000 }, (_, i) => ({
      id: `n${i}`,
      parent: i ? 'n0' : null,
      state: 'Done' as const,
      archived: i > 3,
      retired: false,
      get observed() {
        reads++
        return i ? 'x' : undefined
      }
    }))
    const short = openHelpers(nodes)
    nodes.forEach((n) => sessionHelpers(short, n))
    expect(short).toHaveLength(3)
    expect(reads).toBeLessThan(nodes.length * 5)
  })
})

it('an id that stands there twice leads up both ways, as the search per agent does', () => {
  const nodes = [
    node('n0', null),
    node('n1', 'n0', { observed: 'a' }),
    node('n3', 'n1', { observed: 'b', state: 'Done' }),
    node('n3', 'n3', { observed: 'c', state: 'Working' })
  ]
  const index = new BoardIndex({ run: 'r', nodes, areas: [] })
  for (const n of nodes) {
    expect(batchWorkingHelpers(index, n)).toEqual(workingHelpers(nodes, n))
  }
})
