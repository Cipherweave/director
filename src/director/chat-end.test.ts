// Nothing invisible stands between the last words of a chat and the row over its box.
import { createElement } from 'react'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type * as ConversationFile from './Conversation'
import type { Chat, View } from './shared'

let Conversation: typeof ConversationFile.Conversation
beforeAll(async () => {
  vi.stubGlobal('window', { director: {} })
  vi.stubGlobal('document', { body: { dataset: {} }, addEventListener: () => undefined })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
  ;({ Conversation } = await import('./Conversation'))
})
afterAll(() => vi.unstubAllGlobals())

function chat(more: Partial<Chat>) {
  const node = {
    id: 'd',
    parent: null,
    name: 'Director',
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    messages: [{ from: 'Director', text: 'The lamps are on.' }],
    ...more
  } as Chat
  const view = {
    board: { run: 'r', areas: [], nodes: [node] },
    folder: '/demo',
    available: ['claude']
  } as unknown as View
  const html = renderToStaticMarkup(
    createElement(Conversation, {
      view,
      node,
      draft: '',
      edit: () => undefined,
      pick: () => undefined,
      terminal: () => undefined,
      gear: null
    })
  )
  const [article, below] = html.split('</article>')
  return { article, below }
}

it('the sign of work and the state share the one row over the box', () => {
  for (const state of ['Idle', 'Working'] as const) {
    const { article, below } = chat({ state })
    expect(article).toContain('The lamps are on.')
    expect(article).not.toContain('working-line')
    expect(below).toMatch(/class="summary"[^>]*><div class="working-line"/)
  }
  expect(chat({ state: 'Working' }).below).toContain('Thinking…')
  expect(chat({ state: 'Idle' }).below).toContain('Idle</span>')
})
it('a chat without a box has the sign at its end', () => {
  const { article } = chat({ state: 'Working', helper: 'demo' })
  expect(article).toContain('Thinking…')
})
