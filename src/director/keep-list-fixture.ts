import { expect, vi } from 'vitest'
import { itemMark } from './item-state'
import { listKeeper } from './keep-list'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat, View } from './shared'

export const NOW = Date.now()
export const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    state: 'Working',
    line: '',
    start: NOW - 900000,
    depth: parent ? (parent === 'Director' ? 1 : 2) : 0,
    messages: [],
    ...extra
  }) as Chat
export const item = (text: string, extra: Partial<MapCheck> = {}): MapCheck => ({
  id: text,
  text,
  state: 'open',
  revision: 0,
  created: NOW - 900000,
  ...extra
})
export const row = (n: number, state: string, words: string, extra = {}) => ({
  n,
  state,
  line: `News of ${n}`,
  words,
  ...extra
})
/** A wedding: the Director, the manager "Wedding" and its helper "Ana". */
export function setup(checks: MapCheck[] = []) {
  const d = node('Director', null)
  const m = node('Wedding', 'Director', { kept: true })
  const h = node('Ana', 'Wedding', { task: { state: 'open', at: NOW } })
  const board = {
    run: 'r',
    nodes: [d, m, h],
    areas: [{ id: 'a', name: 'Wedding', manager: 'Wedding', checks }]
  } as Board
  const view = { board, folder: '/x', settings: {} } as unknown as View
  const replies: object[] = []
  const ask = vi.fn(
    async (): Promise<{ text: string; spent: { in: number; out: number } } | undefined> => {
      const r = replies.shift()
      return r && { text: JSON.stringify(r), spent: { in: 1, out: 1 } }
    }
  )
  const keeper = listKeeper(view, ask, () => {})
  let at = NOW - 60000
  const mark = (c: MapCheck) => itemMark(board, board.areas[0], c)
  return {
    d,
    m,
    h,
    board,
    view,
    ask,
    keeper,
    mark,
    /** A whole turn: what it was asked, what it answered, and what the reader makes of it. */
    async turn(n: Chat, from: string, words: string, answer: string, reply?: object) {
      at += 1000
      n.messages.push({ from, text: words, at } as Chat['messages'][0])
      at += 1000
      n.result = { text: answer, at, by: from } as Chat['result']
      n.state = 'Idle'
      if (reply) {
        replies.push(reply)
      }
      keeper.tick(NOW)
      await vi.waitFor(() => expect(keeper.busy()).toBe(0))
      return at
    }
  }
}
