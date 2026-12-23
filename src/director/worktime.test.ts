import { describe, expect, it } from 'vitest'
import { lifecycle } from './lifecycle'
import { track } from './worktime'
import { mapBoard } from './board'
import { enqueue, mustWait, unqueue } from './queue'
import type { Board, Chat, View } from './shared'
import { atPrompt, handIn, turnEnded } from './task'

const node = (name: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id: name,
    parent,
    name,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: parent ? 1 : 0,
    messages: [],
    ...extra
  }) as Chat

describe('the row timer', () => {
  it('runs only while the agent works and stops the moment it stops', () => {
    const n = node('Manager', 'd')
    track([n], 1000)
    expect([n.worked, n.workingSince]).toEqual([undefined, undefined])
    n.state = 'Working'
    track([n], 2000)
    track([n], 9000)
    expect(n.workingSince).toBe(2000)
    n.state = 'Idle'
    track([n], 12000)
    expect([n.worked, n.workingSince, n.idleSince]).toEqual([10000, undefined, 12000])
    // An hour later the timer still says ten seconds.
    track([n], 3600000)
    expect(n.worked).toBe(10000)
    n.state = 'Working'
    track([n], 3600000)
    n.state = 'Idle'
    track([n], 3605000)
    expect(n.worked).toBe(15000)
  })
})

it.each(['claude', 'codex'] as const)(
  'keeps a resting %s manager and saved results while completed helpers leave the map',
  (agent) => {
    const d = node('Director', null)
    const m = node('مكتبة', d.id, { kept: true, agent, completedTurn: true, conversation: 'same' })
    const h = node('分類', m.id, { agent, completedTurn: true })
    const view = {
      board: {
        nodes: [d, m, h],
        run: 'r',
        areas: [
          {
            id: 'a',
            name: m.name,
            manager: m.id,
            checks: [{ id: '1', text: 'Books', state: 'done', revision: 1 }]
          }
        ]
      }
    } as unknown as View
    for (const n of [h, m]) {
      handIn(n, 'OK')
      turnEnded(view.board, n)
    }
    expect(atPrompt(view, h, Date.now())).toBe('close')
    expect(m.task).toBeUndefined()
    h.archived = true
    m.idleSince = Date.now() - 86400000
    const host = { team: { tick() {} }, changing: () => false }
    lifecycle(
      view,
      host as never,
      () => {},
      () => {},
      {} as never
    ).sweep()
    expect(m.retired).toBeFalsy()
    expect(m.away).toBeUndefined()
    expect(atPrompt(view, m, Date.now() + 86400000)).toBeUndefined()
    const shown = mapBoard(view.board, Date.now() + 86400000)
    expect(shown.nodes.map((n) => [n.name, n.state, n.conversation])).toEqual([
      ['Director', 'Idle', undefined],
      ['مكتبة', 'Idle', 'same']
    ])
    expect(shown.finished).toEqual([])
    expect(view.board.nodes).toContain(h)
    expect(h.task?.state).toBe('handed in')
    expect(shown.areas[0].checks[0].state).toBe('done')
  }
)

describe('the mark of a checklist item', () => {
  const board = (manager: Partial<Chat>, check: object) => {
    const d = node('Director', null)
    const m = node('Manager', 'Director', manager)
    return {
      run: 'r',
      nodes: [d, m],
      areas: [
        {
          id: 'a',
          name: 'Manager',
          manager: 'Manager',
          checks: [
            { id: '1', text: 'Item', state: 'doing', assignee: 'Manager', revision: 1, ...check }
          ]
        }
      ]
    } as unknown as Board
  }
  const mark = (b: Board, now: number) => mapBoard(b, now).areas[0].checks[0].mark
  it('turns only while its agent is working on it now', () => {
    expect(mark(board({ state: 'Working' }, {}), 1000)).toBe('doing')
    for (const state of ['Idle', 'Paused', 'Waiting for you', 'Failed', 'Done'] as const) {
      expect(mark(board({ state, idleSince: 999 }, {}), 1000)).toBe('started')
    }
    expect(mark(board({ archived: true }, {}), 1000)).toBe('started')
    expect(mark(board({ away: 5 }, {}), 1000)).toBe('started')
    expect(mark(board({ state: 'Working' }, { paused: true }), 1000)).toBe('started')
  })
  it('never turns for an item that is open or done, however busy the agent is', () => {
    expect(mark(board({ state: 'Working' }, { state: 'open' }), 1000)).toBe('open')
    expect(mark(board({ state: 'Working' }, { state: 'done' }), 1000)).toBe('done')
  })
})

describe('messages to a busy session', () => {
  it('wait while it is mid turn, starting, sending or reloading; a ready session takes them at once', () => {
    expect(mustWait(node('a', null, { interactive: true, ready: true }), false)).toBe(false)
    expect(
      mustWait(node('a', null, { interactive: true, ready: false, state: 'Working' }), false)
    ).toBe(true)
    expect(
      mustWait(node('a', null, { interactive: true, ready: false, state: 'Starting' }), false)
    ).toBe(true)
    expect(mustWait(node('a', null, { state: 'Working' }), false)).toBe(true)
    expect(
      mustWait(
        node('a', null, { interactive: true, ready: true, outgoing: { text: 'x', from: 'You' } }),
        false
      )
    ).toBe(true)
    expect(mustWait(node('a', null, { interactive: true, ready: true }), true)).toBe(true)
  })
  it('are kept oldest first and can be taken back', () => {
    const n = node('a', null)
    const first = enqueue(n, 'one', 'You')
    first.at = 1
    enqueue(n, 'two', 'Director').at = 2
    expect(n.queued?.map((q) => q.text)).toEqual(['one', 'two'])
    expect(unqueue(n, 1)).toBe(true)
    expect(n.queued?.map((q) => q.text)).toEqual(['two'])
    expect(unqueue(n, 2)).toBe(true)
    expect(n.queued).toBeUndefined()
    expect(unqueue(n, 2)).toBe(false)
  })
})
