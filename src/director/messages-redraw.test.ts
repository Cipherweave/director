// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Chat } from './shared'

vi.stubGlobal('director', { command: async () => undefined })
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const { Messages } = await import('./Messages')

const said = (count: number): Chat['messages'] =>
  Array.from({ length: count }, (_, i) =>
    i % 4 === 3
      ? { from: 'Worker', text: `Step ${i}`, tool: true, result: 'done', at: 1000 + i }
      : { from: i % 4 ? 'Worker' : 'You', text: `Words ${i}`, typed: true, at: 1000 + i }
  )
const helper = { id: 'h', name: 'Helper', agent: 'claude', line: 'Reading', messages: [] }
function props(messages: Chat['messages'], more: object = {}) {
  const node = { id: 'w', name: 'Worker', agent: 'claude', messages } as unknown as Chat
  return { node, messages, earlier: 0, agents: [], working: true, pick: () => {}, ...more }
}
function page() {
  const box = document.createElement('div')
  const root = createRoot(box)
  return {
    box,
    draw: (p: ReturnType<typeof props>) => act(() => root.render(createElement(Messages, p)))
  }
}

it('draws only the messages that changed, and shows what a fresh window shows', () => {
  const clock = vi.spyOn(Date.prototype, 'toLocaleTimeString')
  const { box, draw } = page()
  let messages = said(200)
  draw(props(messages))
  expect(clock).toHaveBeenCalledTimes(100)
  const same = () => {
    const fresh = page()
    fresh.draw(props(messages))
    expect(box.innerHTML).toBe(fresh.box.innerHTML)
    clock.mockClear()
  }
  clock.mockClear()
  // The last answer grows.
  messages = messages.map((m, i) => (i === 198 ? { ...m, text: 'Words that go on' } : m))
  draw(props(messages))
  expect(clock).toHaveBeenCalledTimes(1)
  same()
  // The last step ends, and another begins after it.
  const step = { from: 'Worker', text: 'Next step', tool: true, result: 'running' as const }
  messages = [...messages.slice(0, 199), { ...messages[199], result: 'failed' as const }, step]
  draw(props(messages))
  expect(clock).toHaveBeenCalledTimes(0)
  expect(box.textContent).toContain('Next step')
  same()
  // An answer after steps has no header of its own; the oldest messages go.
  messages = [...messages.slice(4), { from: 'Worker', text: 'Done', at: 9000 }]
  draw(props(messages))
  same()
})

it('shows the team under the first answer as it is now', () => {
  const { box, draw } = page()
  const messages = said(8)
  draw(props(messages, { agents: [helper] }))
  expect(box.querySelectorAll('.events')).toHaveLength(1)
  expect(box.textContent).toContain('Reading')
  draw(props(messages, { agents: [{ ...helper, line: 'Writing' }] }))
  expect(box.textContent).toContain('Writing')
  draw(props(messages))
  expect(box.querySelectorAll('.events')).toHaveLength(0)
})
