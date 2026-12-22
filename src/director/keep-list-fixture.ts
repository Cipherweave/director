import { itemMark } from './item-state'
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
  const mark = (c: MapCheck) => itemMark(board, board.areas[0], c)
  return { d, m, h, board, view, mark }
}
