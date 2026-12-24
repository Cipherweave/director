// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const sent: { text?: string; files?: unknown[] }[] = []
let refuse: (e: Error) => void = () => {}
let accept: () => void = () => {}
vi.stubGlobal('director', {
  command: (c: { action: string; text?: string; files?: unknown[] }) =>
    c.action === 'send'
      ? new Promise<void>((yes, no) => {
          sent.push(c)
          accept = yes
          refuse = no
        })
      : Promise.resolve([])
})
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  }
)
const { Conversation } = await import('./Conversation')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { keepUnsent, unsent } = await import('./unsent')
const node = { id: 'n1', name: 'Director', agent: 'claude', state: 'Idle', messages: [] }
const view = {
  board: { run: 'r', nodes: [node], areas: [] },
  available: ['claude'],
  settings: {},
  folder: '/x'
}
const held = () => document.body.dataset.unsent

it('a message holds the window until it is answered, and one that is refused is back in the box', async () => {
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  const draw = () =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(Conversation, {
          gear: null,
          view,
          node,
          pick() {},
          terminal() {},
          draft: unsent('n1'),
          edit(next: string) {
            keepUnsent('n1', next)
            draw()
          }
        } as never)
      )
    )
  const type = (text: string) =>
    act(async () => {
      keepUnsent('n1', text)
      draw()
    })
  const press = () =>
    act(async () => {
      box.querySelector<HTMLButtonElement>('button[aria-label=Send]')!.click()
      await new Promise((done) => setTimeout(done, 50))
    })
  await type('first')
  expect(held()).toBeFalsy()
  await press()
  expect([sent.length, unsent('n1'), held()]).toEqual([1, '', 'message'])
  await act(async () => refuse(new Error('Director is still busy.')))
  expect([unsent('n1'), held()]).toEqual(['first', ''])

  const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
    clipboardData: { files: [new File(['abc'], 'a.txt', { type: 'text/plain' })] }
  })
  await act(async () => void box.querySelector('textarea')!.dispatchEvent(paste))
  expect(held()).toBe('files')
  await press()
  expect([sent.length, sent[1].text, sent[1].files?.length, held()]).toEqual([
    2,
    'first',
    1,
    'message'
  ])
  await act(async () => accept())
  expect([sent.length, unsent('n1'), held()]).toEqual([2, '', ''])
  await act(async () => root.unmount())
})
