// At the end of a hold the app looks again at who still wants the go.
import { describe, expect, it, vi } from 'vitest'
import { node } from './comeback-fixture'
import { expectAll } from './comeback'
import { CONTINUE, wake, paused } from './resume'
import { beginHold, beginHolds, setHold } from './go-hold'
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
  wake(
    view.board.nodes.filter((n) => n.coming === 'waits'),
    host(),
    vi.fn()
  )
}
const goes = (n: Chat) => (n.queued ?? []).filter((q) => q.text === CONTINUE).length

const team = () =>
  board([
    agent('d', { parent: null, depth: 0 }),
    agent('a', { task: open }),
    agent('b', { task: open })
  ])
/** As restart(), with the hold looked at, and the agents then standing at their prompts. */
function start(view: View) {
  rest(view)
  beginHold(view, vi.fn())
  expectAll(view)
  wake(
    view.board.nodes.filter((n) => n.coming === 'waits'),
    host(),
    vi.fn()
  )
  view.board.nodes.forEach((n) => Object.assign(n, { state: 'Idle', coming: undefined }))
}
const all = (view: View) => view.board.nodes.map(goes)

it('a helper whose row waits for a person gets no go', () => {
  const view = board([agent('d', { parent: null, depth: 0 }), agent('h', { task: open })], [
    {
      id: 'a',
      name: 'A',
      checks: [{ id: 'c', text: 't', state: 'doing', assignee: 'h', waits: 'Sam: the price' }]
    }
  ] as View['board']['areas'])
  restart(view)
  expect(goes(view.board.nodes[1])).toBe(0)
})
it('one that hands in during the hold gets no go', () => {
  vi.useFakeTimers()
  const view = team()
  setHold(view, 10)
  start(view)
  view.board.nodes[1].task = { state: 'handed in', at: 2 }
  vi.advanceTimersByTime(20 * 60000)
  expect(all(view)).toEqual([0, 0, 1])
  vi.useRealTimers()
})
it('the hold ends while some are still being opened', () => {
  vi.useFakeTimers()
  const view = team()
  setHold(view, 1)
  rest(view)
  beginHold(view, vi.fn())
  expectAll(view)
  wake(
    view.board.nodes.filter((n) => n.coming === 'waits'),
    host(),
    vi.fn()
  )
  // Opened, but not yet at their prompts when the time is up.
  expect(view.board.nodes[1].coming).toBe('waits')
  vi.advanceTimersByTime(2 * 60000)
  expect(all(view)).toEqual([0, 1, 1])
  vi.useRealTimers()
})

it('a hold given in one project tab counts for every open one', () => {
  vi.useFakeTimers()
  const one = team()
  const two = team()
  setHold(one, 10)
  const startBoth = () => {
    const views = [one, two]
    views.forEach(rest)
    beginHolds(views, vi.fn())
    views.forEach((view) => {
      expectAll(view)
      wake(
        view.board.nodes.filter((n) => n.coming === 'waits'),
        host(),
        vi.fn()
      )
      view.board.nodes.forEach((n) => Object.assign(n, { state: 'Idle', coming: undefined }))
    })
  }
  startBoth()
  expect(all(two)).toEqual([0, 0, 0])
  // The restart after it ends the hold everywhere.
  startBoth()
  expect(all(two)).toEqual([0, 1, 1])
  vi.useRealTimers()
})
