// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'

const copied = vi.hoisted(() => vi.fn())
vi.mock('./Copy', () => ({ copyText: copied }))
import { terminalCopy } from './terminal-copy'

beforeEach(() => copied.mockClear())
/** One terminal; `asks` is its program wanting to fill the clipboard. */
function terminal(remote: boolean) {
  const root = document.createElement('div')
  document.body.append(root)
  let ask: (data: string) => unknown = () => undefined
  const term = {
    parser: {
      registerOscHandler: (_: number, f: typeof ask) => ((ask = f), { dispose: () => undefined })
    },
    modes: { mouseTrackingMode: 'any' }
  }
  terminalCopy(term as unknown as Terminal, root, () => true, remote)
  const mouse = (type: string, x: number, detail = 1) =>
    root.dispatchEvent(
      new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 5, detail })
    )
  const asks = () => {
    ask(`c;${Buffer.from('text').toString('base64')}`)
    return copied.mock.calls.length
  }
  return { mouse, asks, root }
}

it('a program on another computer fills the clipboard only after a selection', () => {
  const t = terminal(true)
  t.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
  expect(t.asks()).toBe(0)
  t.mouse('mousedown', 10)
  expect(t.asks()).toBe(0)
  t.mouse('mouseup', 10)
  expect(t.asks()).toBe(0)
  t.mouse('mousedown', 10)
  t.mouse('mouseup', 90)
  expect(t.asks()).toBe(1)
  t.mouse('mousedown', 10, 2)
  t.mouse('mouseup', 10, 2)
  expect(t.asks()).toBe(2)
})
it('here a click or a key is enough, as before', () => {
  const t = terminal(false)
  expect(t.asks()).toBe(0)
  t.mouse('mousedown', 10)
  t.mouse('mouseup', 10)
  expect(t.asks()).toBe(1)
})
