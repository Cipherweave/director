// A small team for the tests of what a parent is told, and when it is woken.
import { vi } from 'vitest'
import { notices } from './notices'
import { teamNote } from './team-note'
import type { Chat, View } from './shared'

export const t0 = 1e12
export const MIN = 60000
export const chat = (id: string, parent: string | null, more: Partial<Chat> = {}) =>
  ({
    id,
    name: id,
    parent,
    agent: 'claude',
    state: 'Idle',
    start: t0,
    messages: parent ? [{ from: 'Director', text: 'go' }] : [],
    line: '',
    interactive: true,
    ready: true,
    ...more
  }) as Chat
export const manager = (id: string, more: Partial<Chat> = {}) =>
  chat(id, 'd', { kept: true, ...more })
export function world(...nodes: Chat[]) {
  const d = chat('d', null)
  const board = { areas: [], nodes: [d, ...nodes] } as unknown as View['board']
  const view = { board, settings: { keepList: false } } as View
  const deliver = vi.fn((n: Chat) => {
    woken.push(n.queued!.map((q) => q.text).join())
    n.queued = undefined
  })
  const woken: string[] = []
  const n = notices(view, () => {
    for (const node of board.nodes) {
      if (node.queued?.length) {
        deliver(node)
      }
    }
  })
  return {
    d,
    board,
    woken,
    tell: n.tell,
    note: (now: number, who = d) => teamNote(board, who, now)?.text,
    read(now: number, who = d) {
      const note = teamNote(board, who, now)
      note?.read()
      return note?.text
    },
    /** A tick each second, as the app does. */
    run(from: number, to: number) {
      for (let t = from; t <= to; t += 1000) {
        n.tick(t)
      }
    }
  }
}
