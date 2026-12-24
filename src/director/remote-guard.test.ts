// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { View } from './shared'

const sent: unknown[] = []
vi.stubGlobal('director', { command: async (c: unknown) => void sent.push(c) })
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const { RemoteGuard } = await import('./RemoteGuard')

it('closes the tab of a computer whose view cannot be drawn, and shows the next one', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const said = vi.fn()
  window.addEventListener('failure', (e) => said((e as CustomEvent).detail))
  const box = document.createElement('div')
  const root = createRoot(box)
  const draw = (run: string, words: unknown, remote?: object) =>
    act(async () => {
      const view = { board: { run, nodes: [], areas: [] }, remote } as unknown as View
      root.render(
        createElement(RemoteGuard, { view, children: createElement('p', null, words as string) })
      )
    })
  await draw('theirs', 'Hello', {})
  expect(box.textContent).toBe('Hello')
  await draw('theirs', { no: 'text' }, {})
  expect(sent).toEqual([{ action: 'closeTab', id: 'theirs' }])
  expect(said).toHaveBeenCalledWith(expect.stringContaining('its tab was closed.'))
  await draw('mine', 'Here again')
  expect(box.textContent).toBe('Here again')
  // A fault in this computer's own view is not hidden.
  await expect(draw('mine', { no: 'text' })).rejects.toThrow('not valid')
  expect(sent).toHaveLength(1)
})
