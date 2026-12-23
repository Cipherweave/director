import { describe, expect, it, vi } from 'vitest'
import { ASK, atPrompt, handIn, SETTLE, settleTasks, turnEnded } from './task'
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
    end: now - SETTLE,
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

describe('the end of a turn of a helper', () => {
  it('never closes one whose own check still runs, however long that is silent', () => {
    const h = chat('h')
    expect(atPrompt(board(h, check), h, now)).toBeUndefined()
    expect(atPrompt(board(h, check), h, now + 9e7)).toBeUndefined()
    // The check ended: now it is asked, not closed.
    expect(atPrompt(board(h, { ...check, state: 'Done' }), h, now)).toBe('ask')
  })
  it('waits until a background task had time to show', () => {
    const h = chat('h', { end: now - 1000 })
    expect(atPrompt(board(h), h, now)).toBeUndefined()
  })
  it('closes after its result; a row marked ready says nothing about the helper', () => {
    const h = chat('h')
    const view = board(h)
    view.board.areas = [
      {
        id: 'a',
        name: 'A',
        checks: [{ id: 'c', text: 'T', state: 'doing', assignee: 'h', revision: 1 }]
      }
    ]
    expect(atPrompt(view, h, now)).toBe('ask')
    view.board.areas[0].checks[0].ready = true
    expect(atPrompt(view, h, now)).toBe('ask')
    const other = chat('h')
    view.board.areas[0].checks[0] = {
      id: 'c',
      text: 'T',
      state: 'doing',
      assignee: 'h',
      revision: 1
    }
    handIn(other, ' All good ')
    expect(view.board.areas[0].checks[0]).toMatchObject({
      state: 'doing',
      revision: 1
    })
    expect(view.board.areas[0].checks[0].waits).toBeUndefined()
    expect(other.task?.result).toBe('All good')
    expect(atPrompt(board(other), other, now)).toBe('close')
    // A sub agent of its own still works: closing now would cut it off. A command does not hold it.
    const sub = { ...check, parent: other.id, observed: other.id, helper: 'Agent' }
    expect(atPrompt(board(other, sub), other, now)).toBeUndefined()
    expect(atPrompt(board(other, { ...sub, state: 'Done' }), other, now)).toBe('close')
    // Its end was never told: an hour after the helper's own last turn that is enough.
    expect(atPrompt(board(other, sub), other, now + 36e5)).toBe('close')
    expect(atPrompt(board(other, { ...sub, helper: 'Process' }), other, now)).toBe('close')
  })
  it('asks once; its answer is what its parent hears (team-note.test.ts)', () => {
    const h = chat('h')
    const act = { close: vi.fn(), ask: vi.fn() }
    for (let i = 0; i < 5; i++) {
      settleTasks(board(h), now + i, act)
    }
    expect([act.close, act.ask].map((f) => f.mock.calls.length)).toEqual([0, 1])
    expect(ASK).toContain('worker-done')
  })
  it('leaves alone managers, paused ones, a question, a timer and a helper with helpers', () => {
    for (const more of [
      { kept: true },
      { held: true },
      { question: true },
      { restored: true },
      { state: 'Working' as const },
      { wake: { at: now + 1, text: 'x' } }
    ]) {
      const h = chat('h', more)
      expect(atPrompt(board(h), h, now)).toBeUndefined()
    }
    const h = chat('h')
    expect(atPrompt(board(h, chat('x', { parent: 'h' })), h, now)).toBeUndefined()
    expect(() => handIn(chat('d', { parent: null }), 'x')).toThrow()
  })
})
it('a turn the plan ended is told at once and the helper is not asked to go on', () => {
  const n = { ...chat('h'), task: { state: 'open' as const, at: 1 } }
  const told: string[] = []
  turnEnded({ areas: [], nodes: [n] } as never, n, 'The limit of the plan is reached', (_, t) =>
    told.push(t)
  )
  expect(told).toEqual(['stopped before finishing. The limit of the plan is reached.'])
  expect(n.task).toMatchObject({ asked: expect.any(Number) })
})
