import { describe, expect, it } from 'vitest'
import { lifecycle } from './lifecycle'
import { newChat, sinceReload, track } from './worktime'
import { rowTime, totalTime } from '../shared/agent-map/layers'
import { mapBoard } from './board'
import { enqueue, menuOnly, mustWait, unqueue } from './queue'
import type { Board, Chat, View } from './shared'
import { mayClose, turnEnded } from './task'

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
  it('starts at zero with a new chat, and the total goes on', () => {
    const n = node('Manager', 'd', { state: 'Working' })
    track([n], 1000)
    // The reload itself still counts for the chat before.
    Object.assign(n, newChat(n, 61000))
    n.state = 'Idle'
    track([n], 61500)
    expect([rowTime(n, 61500), totalTime(n, 61500)]).toEqual([500, 60500])
    n.state = 'Paused'
    track([n], 900000)
    n.state = 'Working'
    track([n], 900000)
    expect([rowTime(n, 902000), totalTime(n, 902000)]).toEqual([2500, 62500])
    // Also when nothing was running, and again with the next chat.
    n.state = 'Idle'
    track([n], 902000)
    Object.assign(n, newChat(n, 950000))
    expect([rowTime(n, 999000), totalTime(n, 999000)]).toEqual([0, 62500])
  })
  it('of an agent reloaded by an older version counts at most what fits since that reload', () => {
    const old = node('Manager', 'd', { worked: 72_000_000, swapped: 1_000_000 })
    sinceReload(old, 4_600_000)
    expect([rowTime(old, 0), totalTime(old, 0)]).toEqual([3_600_000, 72_000_000])
    // Asked again at the next start, it stays as it is.
    sinceReload(old, 9_000_000)
    expect(rowTime(old, 0)).toBe(3_600_000)
    const never = node('Manager', 'd', { worked: 5000 })
    sinceReload(never, 9000)
    expect(rowTime(never, 0)).toBe(5000)
    const short = node('Manager', 'd', { worked: 5000, swapped: 1000 })
    sinceReload(short, 9_000_000)
    expect(rowTime(short, 0)).toBe(5000)
  })
})

it.each(['claude', 'codex'] as const)(
  'keeps a resting %s manager and never closes or files an old finished helper',
  (agent) => {
    const d = node('Director', null)
    const m = node('مكتبة', d.id, { kept: true, agent, completedTurn: true, conversation: 'same' })
    const h = node('分類', m.id, { agent, completedTurn: true })
    const old = Date.now() - 86400000
    const view = {
      board: {
        nodes: [d, m, h],
        run: 'r',
        areas: [
          {
            id: 'a',
            name: m.name,
            manager: m.id,
            checks: [{ id: '1', text: 'Books', state: 'done', revision: 1, completed: old }]
          }
        ]
      }
    } as unknown as View
    for (const n of [h, m]) {
      turnEnded(n)
      n.state = n === h ? 'Done' : 'Idle'
      n.end = old
    }
    expect(m.task).toBeUndefined()
    m.idleSince = old
    const host = {
      team: { tick() {} },
      changing: () => false,
      close: () => {
        throw new Error('A sweep closed a helper')
      }
    }
    lifecycle(
      view,
      host as never,
      () => {},
      () => {},
      {} as never
    ).sweep()
    expect(m.retired).toBeFalsy()
    expect(m.away).toBeUndefined()
    expect(mayClose(view, m, Date.now() + 86400000)).toBe(false)
    const shown = mapBoard(view.board, Date.now() + 86400000)
    expect(shown.nodes.map((n) => [n.name, n.state, n.conversation])).toEqual([
      ['Director', 'Idle', undefined],
      ['مكتبة', 'Idle', 'same']
    ])
    expect(shown.finished).toEqual([])
    expect(view.board.nodes).toContain(h)
    expect(h.archived).toBeFalsy()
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
  const own = { text: 'x', from: 'You' }
  const at = (extra: object, reloading = false) =>
    mustWait(node('a', null, { interactive: true, agent: 'claude', ...extra }), reloading)
  it('go in at once in Claude, whatever it is doing; elsewhere they wait for the prompt', () => {
    for (const extra of [{ state: 'Working' }, { state: 'Idle', ready: false }, { ready: true }]) {
      expect(at(extra)).toBe(false)
    }
    expect(at({ state: 'Working', agent: 'codex' })).toBe(true)
    expect(at({ state: 'Working', interactive: false })).toBe(true)
  })
  it('that are commands stay with the menu at a Codex prompt, and from a phone always', () => {
    const at = (agent: 'claude' | 'codex', ready: boolean, phone = false, text = '/model') =>
      menuOnly(text, node('a', null, { interactive: true, agent, ready }), phone)
    expect([at('claude', true), at('claude', false), at('codex', false)]).toEqual([
      false,
      false,
      false
    ])
    expect([at('codex', true), menuOnly('/model'), menuOnly('\x07/model')]).toEqual([
      true,
      true,
      true
    ])
    for (const agent of ['claude', 'codex'] as const) {
      for (const ready of [true, false]) {
        const phone = ['/model', '!ls', ' !ls', '\x01!ls', '\x1b/model', 'Go on!'].map((t) =>
          at(agent, ready, true, t)
        )
        expect(phone).toEqual([true, true, true, true, true, false])
        expect(at(agent, ready, false, '!ls')).toBe(false)
      }
    }
  })
  it('wait only for a question, a covered box, a start and the one being typed', () => {
    for (const extra of [
      { question: true },
      { pending: 'Allow?' },
      { state: 'Waiting for you' },
      { state: 'Working', covered: true },
      { state: 'Starting' },
      { coming: 'opens' },
      { state: 'Working', outgoing: own }
    ]) {
      expect(at(extra)).toBe(true)
    }
    expect(at({ state: 'Working' }, true)).toBe(true)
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
