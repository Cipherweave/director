// A small board for tests.
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

export const board = (
  checks: Partial<MapCheck>[],
  nodes: Partial<Chat>[] = [],
  more: { id: string; manager?: string; checks: Partial<MapCheck>[] }[] = []
) => {
  const base = { messages: [], agent: 'claude', completedTurn: true }
  const item = (c: Partial<MapCheck>, i: number) => ({
    id: c.id ?? `i${i}`,
    text: c.text ?? `Item ${'abcdefgh'[i]}`,
    state: 'open',
    revision: 0,
    ...c
  })
  const areas = [{ id: 'a', name: 'Trip', manager: 'm', checks }, ...more].map((a) => ({
    ...a,
    name: 'Trip',
    checks: a.checks.map(item)
  }))
  const all = [
    { id: 'd', parent: null, state: 'Idle' },
    { id: 'm', parent: 'd', kept: true, state: 'Idle', name: 'Trip' },
    ...nodes
  ].map((n) => ({ ...base, ...n }))
  return { nodes: all, areas } as unknown as Board
}
