import { describe, expect, it, vi } from 'vitest'
import { closeFinished, handIn, mayClose, turnEnded } from './task'
import type { Chat, View } from './shared'

const now = 1e12
const chat = (id: string, more: Partial<Chat> = {}) =>
  ({
    id,
    name: id,
    parent: 'm',
    agent: 'claude',
    depth: 2,
    state: 'Idle',
    start: now - 9e5,
    end: now - 20000,
    completedTurn: true,
    interactive: true,
    ready: true,
    messages: [],
    ...more
  }) as unknown as Chat
const board = (...nodes: Chat[]) =>
  ({
    board: { areas: [], nodes: [chat('m', { parent: 'd', kept: true }), ...nodes] }
  }) as unknown as View
const check = chat('check', {
  parent: 'h',
  helper: 'Process',
  observed: 'h',
  state: 'Working'
})

const said = (more: Partial<Chat> = {}) =>
  chat('h', { task: { state: 'handed in', at: 1, result: 'All good' }, ...more })

describe('a helper that said itself that it is finished', () => {
  it('is closed at rest, once; one that only ended its turn never is', () => {
    const h = said()
    const close = vi.fn((n: Chat) => void (n.closing = true))
    const view = board(h, chat('x'))
    closeFinished(view, now, close)
    closeFinished(view, now + 9e7, close)
    expect(close.mock.calls.map(([n]) => n.id)).toEqual(['h'])
  })
  it('stays while an agent of its own works; a command left behind does not hold it', () => {
    const h = said()
    const sub = { ...check, helper: 'Agent' }
    expect(mayClose(board(h, sub), h, now)).toBe(false)
    expect(mayClose(board(h, { ...sub, state: 'Done' }), h, now)).toBe(true)
    // Its end was never told: an hour after the helper's own last turn that is enough.
    expect(mayClose(board(h, sub), h, now + 36e5)).toBe(true)
    expect(mayClose(board(h, check), h, now)).toBe(true)
    expect(mayClose(board(h, chat('y', { parent: 'h' })), h, now)).toBe(false)
  })
  it('stays while it works, asks, is paused or was only opened again, and a manager always', () => {
    for (const more of [
      { kept: true },
      { held: true },
      { question: true },
      { restored: true },
      { state: 'Working' as const }
    ]) {
      const h = said(more)
      expect(mayClose(board(h), h, now)).toBe(false)
    }
    expect(() => handIn(chat('d', { parent: null }), 'x')).toThrow()
  })
  it('keeps its words, and changes no row', () => {
    const h = chat('h')
    const view = board(h)
    const row = { id: 'c', text: 'T', state: 'doing' as const, assignee: 'h', revision: 1 }
    view.board.areas = [{ id: 'a', name: 'A', checks: [{ ...row }] }]
    handIn(h, ' All good ')
    expect(h.task?.result).toBe('All good')
    expect(view.board.areas[0].checks[0]).toEqual(row)
  })
})
it('a turn the plan ended says why on the map, and nobody is asked to go on', () => {
  const n = chat('h', { task: { state: 'open', at: 1 } })
  turnEnded(n, 'The limit of the plan is reached')
  expect([n.state, n.line, n.trouble]).toEqual([
    'Idle',
    'The limit of the plan is reached',
    'The limit of the plan is reached'
  ])
  expect([n.queued, n.outgoing, n.messages]).toEqual([undefined, undefined, []])
})
