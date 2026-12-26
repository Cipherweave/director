// Two windows show one Codex. One of them is hidden while a message is being typed into the program.
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Chat } from './shared'

process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
const { programPort, remoteTerminal, terminalCommand, unwatchTerminals } =
  await import('./program-io')
const { programScreen } = await import('./program-screen')
const { screenTail } = await import('./screen-tail')
const { sizeSign } = await import('./terminal-grid')

const win = {
  isDestroyed: () => false,
  webContents: { send: () => undefined }
} as unknown as BrowserWindow
const LAPTOP: [number, number] = [90, 30]
const HOME: [number, number] = [150, 50]
let count = 0

/** A Codex at rest, shown at home and on a laptop. `slow`: so long until it draws what was typed. */
async function shared(slow = 20) {
  const key = `codex-${++count}`
  let size = [80, 24]
  let box = ''
  let mute = false
  const received: string[] = []
  const states: string[] = []
  const sizes: string[] = []
  const laptop: string[] = []
  const reasons: string[] = []
  const guard = programScreen(
    '',
    (e) => e.screenState && states.push(e.screenState),
    (frame) => {
      const f = frame as { data?: string; cols?: number; rows?: number }
      if (f.cols && f.rows) {
        size = [f.cols, f.rows]
        sizes.push(`${size}`)
        setTimeout(draw, 5)
      } else if (f.data === '\r') {
        const text = box
        received.push(text)
        box = ''
        setTimeout(() => {
          if (!mute) {
            guard.event('UserPromptSubmit', text)
          }
          draw()
        }, 50)
      } else if (f.data) {
        box += f.data.startsWith('\x1b[200~') ? f.data.slice(6, -6) : f.data
        setTimeout(draw, slow)
      }
    },
    () => false,
    (reason) => reasons.push(reason),
    'codex',
    true
  )
  const node = { id: key, screen: key, parent: 'd', messages: [] } as unknown as Chat
  const port = programPort(key, guard, screenTail(), node)
  function draw() {
    const wide = new RegExp(`.{1,${size[0] - 4}}`, 'gu')
    const lines = box.split('\n').flatMap((line) => line.match(wide) ?? [''])
    const text = `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› ${lines.join('\r\n  ')}\r\n\r\n  GPT-6-Astra default · ~/demo`
    guard.feed(Buffer.from(text))
    port.write(text)
  }
  const entry = { view: { board: { nodes: [node] } } } as never
  const fits = ([x, y]: number[], at?: 'laptop') =>
    at
      ? remoteTerminal({ action: 'size', id: key, x, y }, entry, at, () => undefined)
      : terminalCommand({ action: 'size', id: key, x, y }, win, node)
  await fits(HOME)
  remoteTerminal({ action: 'attach', id: key }, entry, 'laptop', (_, text) => laptop.push(text))
  void fits(LAPTOP, 'laptop')
  draw()
  await vi.advanceTimersByTimeAsync(500)
  guard.event('SessionStart')
  await vi.advanceTimersByTimeAsync(3000)
  expect(size).toEqual(LAPTOP)
  expect(states.at(-1)).toBe('ready')
  states.length = sizes.length = laptop.length = 0
  return {
    guard,
    fits,
    received,
    states,
    sizes,
    laptop,
    reasons,
    size: () => size,
    silent: () => (mute = true),
    end() {
      guard.close()
      port.close()
      unwatchTerminals('laptop')
    }
  }
}
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const short = 'Look at this item.'
const middle = 'Look at this synthetic item with care, please. '.repeat(4).trimEnd()
const long = `${'Look at this synthetic item. '.repeat(70).trimEnd()}\n\nThen report the result.`
for (const [name, text] of Object.entries({ short, middle, long })) {
  for (const after of [1, 30, 100, 200, 290]) {
    it(`a ${name} message goes in once though the laptop is hidden ${after} ms after its start`, async () => {
      const t = await shared()
      t.guard.ask(text)
      await pass(after)
      void t.fits([0, 0], 'laptop')
      await pass(9000)
      expect(t.states).not.toContain('unsent')
      expect(t.received).toEqual([text])
      // The program has the size of the window that is left, and the laptop heard of it.
      expect(t.size()).toEqual(HOME)
      expect(t.laptop.join('')).toContain(sizeSign(HOME))
      t.end()
    })
  }
}
it('hidden and shown again, closed, and another size: the last one holds after the message', async () => {
  const t = await shared()
  t.guard.ask(long)
  for (const size of [[0, 0], LAPTOP, [0, 0], [100, 40]]) {
    await pass(130)
    void t.fits(size, 'laptop')
  }
  // Until then every window stays at the size the program has.
  expect(t.laptop.join('')).not.toContain('\u001b]5151;')
  await pass(9000)
  expect(t.states).not.toContain('unsent')
  expect(t.received).toEqual([long])
  expect(t.size()).toEqual([100, 40])
  t.end()
})
it('takes a new size at once while nothing is being typed', async () => {
  const t = await shared()
  void t.fits([0, 0], 'laptop')
  expect(t.size()).toEqual(HOME)
  expect(t.laptop.join('')).toContain(sizeSign(HOME))
  t.end()
})
it('waits no longer than ten seconds, and the size then stays, also for a message in a wide box', async () => {
  const t = await shared(30000)
  t.guard.ask(long)
  await pass(100)
  void t.fits([0, 0], 'laptop')
  await pass(9000)
  expect(t.size()).not.toEqual(HOME)
  await pass(1500)
  expect(t.size()).toEqual(HOME)
  expect(t.received).toEqual([])
  // Then it goes in whole, once, and the size from before it does not come back.
  await pass(120000)
  expect(t.received).toEqual([long])
  expect(t.size()).toEqual(HOME)
  t.end()
})
it('a message without an answer gives the size free, and is not typed again', async () => {
  const t = await shared()
  t.silent()
  t.guard.ask(middle)
  await pass(100)
  void t.fits([0, 0], 'laptop')
  await pass(30000)
  expect(t.size()).toEqual(HOME)
  expect(t.received.filter(Boolean)).toEqual([middle])
  t.end()
})
it('the person types: the size comes before their key', async () => {
  const t = await shared()
  t.guard.ask(long)
  await pass(100)
  void t.fits([0, 0], 'laptop')
  t.guard.send({ action: 'input', text: 'x' })
  expect(t.size()).toEqual(HOME)
  await pass(5000)
  expect(t.received).toEqual([])
  t.end()
})
it('a program that ends gets no size any more', async () => {
  const t = await shared()
  t.guard.ask(middle)
  await pass(100)
  void t.fits([0, 0], 'laptop')
  t.end()
  await pass(20000)
  expect(t.sizes).not.toContain(`${HOME}`)
})
