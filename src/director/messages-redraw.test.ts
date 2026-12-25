// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Chat } from './shared'

vi.stubGlobal('director', { command: async () => undefined })
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
/** What waits until nothing else is to do. */
let idle: (() => void)[] = []
vi.stubGlobal('requestIdleCallback', (act: () => void) => idle.push(act))
const rest = () =>
  act(() => {
    while (idle.length) {
      idle.shift()!()
    }
  })
const { Messages } = await import('./Messages')
const { useChatScroll } = await import('./useChatScroll')

const said = (count: number): Chat['messages'] =>
  Array.from({ length: count }, (_, i) =>
    i % 4 === 3
      ? { from: 'Worker', text: `Step ${i}`, tool: true, result: 'done', at: 1000 + i }
      : { from: i % 4 ? 'Worker' : 'You', text: `Words ${i}`, typed: true, at: 1000 + i }
  )
const helper = { id: 'h', name: 'Helper', agent: 'claude', line: 'Reading', messages: [] }
function props(messages: Chat['messages'], more: object = {}) {
  const node = { id: 'w', name: 'Worker', agent: 'claude', messages } as unknown as Chat
  return {
    node,
    messages,
    earlier: 0,
    agents: [],
    by: () => undefined,
    working: true,
    pick: () => {},
    ...more
  }
}
function page() {
  const box = document.createElement('div')
  const root = createRoot(box)
  return {
    box,
    draw: (p: ReturnType<typeof props>, then = rest) => {
      act(() => root.render(createElement(Messages, p)))
      then()
    }
  }
}

const rows = (box: Element) => [...box.querySelectorAll('.part > *')].map((row) => row.outerHTML)

it('opens a long chat with its end, and draws the rest when there is time for it', () => {
  const { box, draw } = page()
  const messages = said(2000)
  draw(props(messages), () => {})
  expect(rows(box).length).toBeLessThan(80)
  expect(box.textContent).toContain('Words 1998')
  const places = box.querySelectorAll<HTMLElement>('.part')
  // What is not drawn yet keeps its place.
  expect(Number.parseInt(places[0].style.height)).toBeGreaterThan(100)
  const near = Object.assign(new Event('contentvisibilityautostatechange'), { skipped: false })
  act(() => void places[0].dispatchEvent(near))
  expect(places[0].textContent).toContain('Words 0')
  expect(places[5].textContent).toBe('')
  rest()
  expect(rows(box)).toHaveLength(2000)
  expect(places[0].style.height).toBe('')
})

it('keeps the older messages as they are when even older ones come in front', () => {
  const { box, draw } = page()
  const messages = said(120)
  draw(props(messages))
  const before = [...box.querySelectorAll('.part > *')].slice(20)
  draw(props([...said(90), ...messages], { earlier: 90 }))
  expect([...box.querySelectorAll('.part > *')].slice(-before.length)).toEqual(before)
  expect(before.every((row) => box.contains(row))).toBe(true)
})

it("keeps a helper's messages when its older ones come in after the task", () => {
  const { box, draw } = page()
  const said = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => {
      const n = from + i
      return { key: `k${n}`, from: n % 3 ? 'Worker' : 'You', text: `<${n}>`, typed: true, at: n }
    })
  const task = { key: 'task', from: 'Lead', text: 'The task', at: 1 }
  const own = () => [...box.querySelectorAll('.part > *')]
  // First only what the app saw itself, then the transcript.
  draw(props([task, { key: 'step 0', from: 'Worker', text: 'Reading' }]))
  draw(props([task, ...said(400, 600)]))
  for (const from of [200, 0]) {
    // The part the older ones join may be made anew.
    const before = own().slice(20)
    draw(props([task, ...said(from, 600)]), () => {})
    expect(before.every((row) => box.contains(row))).toBe(true)
    rest()
    expect(own()).toHaveLength(601 - from)
    expect(own()[0].textContent).toContain('The task')
  }
})

it('goes on following when the card at the very end is opened', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  const moved = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  const speed = { from: 'Director', text: 'Quicker now', speed: 'Two rest', at: 3 }
  function Page({ messages }: { messages: Chat['messages'] }) {
    const p = props(messages)
    const { list } = useChatScroll('run', p.node)
    const article = createElement('article', {}, createElement(Messages, p))
    return createElement('div', { ref: list }, article)
  }
  const open = (messages: Chat['messages']) => {
    const box = document.createElement('div')
    act(() => createRoot(box).render(createElement(Page, { messages })))
    // That alone tells the page: the event comes by itself.
    act(() => void (box.querySelector('details')!.open = true))
  }
  open([...said(8), speed])
  expect(moved).not.toHaveBeenCalled()
  open([speed, ...said(8)])
  expect(moved).toHaveBeenCalledTimes(1)
})

it('draws only the messages that changed, and shows what a fresh window shows', () => {
  const clock = vi.spyOn(Date.prototype, 'toLocaleTimeString')
  const { box, draw } = page()
  let messages = said(200)
  draw(props(messages))
  expect(clock).toHaveBeenCalledTimes(100)
  const same = () => {
    const fresh = page()
    fresh.draw(props(messages))
    expect(rows(box)).toEqual(rows(fresh.box))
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
