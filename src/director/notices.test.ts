import { expect, it } from 'vitest'
import { questionsAsked, recordEnd } from './notices'
import type { Chat, View } from './shared'

const chat = (id: string, parent: string | null, more: Partial<Chat> = {}) =>
  ({ id, name: id, parent, state: 'Idle', messages: [], agent: 'claude', ...more }) as Chat
const team = (m: Partial<Chat> = {}) => {
  const nodes = [chat('d', null), chat('m', 'd', { kept: true, ...m }), chat('h', 'm')]
  return { nodes, view: { board: { nodes, areas: [] } } as unknown as View }
}

it('a question is shown on the map from its start, and nobody is written to', () => {
  const { nodes, view } = team()
  nodes[2].question = true
  for (const t of [1000, 21000, 60000]) {
    questionsAsked(view, t)
  }
  expect(nodes[2].askedAt).toBe(1000)
  nodes[2].question = false
  questionsAsked(view, 70000)
  expect(nodes[2].askedAt).toBeUndefined()
  expect(nodes.flatMap((n) => [n.queued, n.outgoing, ...n.messages]).filter(Boolean)).toEqual([])
})

it('leaves a stopped chat paused with the reason and time of the exit', () => {
  const n = chat('d', null, { state: 'Working', conversation: 'chat-a' })
  const at = Date.UTC(2026, 11, 29, 15, 30)
  const reason = 'The program exited with code 1.'
  recordEnd(n, reason, at)
  expect(n).toMatchObject({ state: 'Paused', end: at, conversation: 'chat-a' })
  expect(n.line).toBe(
    `${reason} (${new Date(at).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    })})`
  )
  expect(n.messages).toMatchObject([{ text: reason, from: 'Director app' }])
})
