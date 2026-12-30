// December 29: three of four helpers stood "Ready" and never got their order. Codex was still drawing
// itself at the wide size when the app looked, once, whether the way was free.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'

const box = (row: number) =>
  `\u001b[2J\u001b[H>_ OpenAI Codex (v0.180.0)\u001b[${row};1H› \u001b[${row + 2};3HGPT-6.2-Sol default · ~/demo\u001b[${row};3H`
const task = Array.from({ length: 14 }, (_, i) => `Line ${i} of the order of a helper`).join('\n')

function open(first: string) {
  const computer = { reads: false }
  const wrote: string[] = []
  const states: string[] = []
  const guard = programScreen(
    first,
    (e) => e.screenState && states.push(e.screenState),
    (f) => 'data' in f && wrote.push(String(f.data)),
    () => computer.reads,
    () => undefined,
    'codex'
  )
  guard.feed(Buffer.from(`\u001b[?2004h${box(4)}`))
  return { computer, wrote, states, guard }
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('waits for a Codex that is still drawing at the wide size, and types the order once', async () => {
  const { computer, wrote, states, guard } = open(task)
  await vi.advanceTimersByTimeAsync(3050)
  computer.reads = true
  await vi.advanceTimersByTimeAsync(20000)
  expect(wrote).toEqual([])
  expect(states.at(-1)).toBe('sending')
  computer.reads = false
  guard.feed(Buffer.from(box(60)))
  await vi.advanceTimersByTimeAsync(1500)
  expect(wrote.join('')).toContain('Line 0 of the order')
  expect(wrote.join('').match(/Line 0 of/g)).toHaveLength(1)
  expect(states).not.toContain('unsent')
  guard.close()
})

it('says again that it is ready after it refused words on a screen that then stands still', async () => {
  const { computer, wrote, states, guard } = open('')
  await vi.advanceTimersByTimeAsync(3100)
  expect(states.at(-1)).toBe('ready')
  computer.reads = true
  expect(() => guard.ask('Hello')).toThrow()
  computer.reads = false
  const before = states.length
  await vi.advanceTimersByTimeAsync(1100)
  expect(states.slice(before)).toEqual(['ready'])
  guard.ask('Hello')
  guard.feed(Buffer.from(box(4).replace('› ', '› Hello')))
  await vi.advanceTimersByTimeAsync(400)
  expect(wrote).toEqual(['\u001b[200~Hello\u001b[201~', '\r'])
  guard.close()
})
