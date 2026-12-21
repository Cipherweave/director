import { describe, expect, it, vi } from 'vitest'
import { helpersText, reloadGate, workingHelpers } from './reload-wait'
import type { Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({ id, parent, name: id, state: 'Idle', messages: [], ...extra }) as Chat

function setup() {
  const director = node('d', null, { ready: true, interactive: true })
  const sub = node('sub', 'd', { observed: 'a1', state: 'Working' })
  const inner = node('inner', 'sub', { observed: 'a2', state: 'Working' })
  const task = node('task', 'd', { observed: 'bg-1', state: 'Working' })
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
    expect(helpersText(3)).toBe('3 helpers are still working')
    expect(helpersText(1)).toBe('1 helper is still working')
  })
  it('waits by default: the old session keeps running until the last helper has finished', () => {
    const { director, sub, inner, task, reload, gate } = setup()
    expect(gate.request(director)).toEqual({ waiting: true, helpers: 3 })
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
    expect(gate.request(director, 'now')).toEqual({ waiting: false, helpers: 3 })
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
    expect(director.reloadError).toBe('Reload did not start. Finish this turn before reloading.')
  })
})
