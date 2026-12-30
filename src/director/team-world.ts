// A small team for tests.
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
  return { d, board: { areas: [], nodes: [d, ...nodes] } as unknown as View['board'] }
}
