// A small board for the tests of free-work and push.
import type { Mark } from './free-work'
import type { Board, Chat } from './shared'

export const board = (
  checks: Partial<Mark>[],
  nodes: Partial<Chat>[] = [],
  more: { id: string; manager?: string; checks: Partial<Mark>[] }[] = []
) => {
  const base = { messages: [], agent: 'claude', completedTurn: true }
  const item = (c: Partial<Mark>, i: number) => ({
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
