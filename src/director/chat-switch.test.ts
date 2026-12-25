// @vitest-environment happy-dom
// The sign of work belongs to one chat: it does not come along into the next one.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, expect, it, vi } from 'vitest'
import type { Chat, View } from './shared'

afterAll(() => vi.unstubAllGlobals())

it('an idle chat never shows the work of the one before', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  Object.assign(window, { director: { command: () => new Promise(() => {}), send: () => {} } })
  const { Conversation } = await import('./Conversation')
  const chat = (id: string, state: Chat['state']) =>
    ({
      id,
      parent: null,
      name: id,
      agent: 'claude',
      model: '',
      state,
      line: '',
      messages: []
    }) as unknown as Chat
  const nodes = [chat('a', 'Working'), chat('b', 'Idle')]
  const view = {
    board: { run: 'r', areas: [], nodes },
    folder: '/demo',
    available: ['claude']
  } as unknown as View
  const place = document.createElement('div')
  const root = createRoot(place)
  const none = () => undefined
  const more = { draft: '', edit: none, pick: none, terminal: none, gear: null }
  const row = async (node: Chat) => {
    await act(async () => root.render(createElement(Conversation, { view, node, ...more })))
    return place.querySelector('.summary')!.textContent
  }
  expect(await row(nodes[0])).toContain('Thinking')
  expect(await row(nodes[1])).toBe('Idle')
  await act(async () => root.unmount())
})
