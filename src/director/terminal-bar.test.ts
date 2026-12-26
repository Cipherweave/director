// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'

// The page here draws nothing: letters are 10 by 20.
for (const [name, size] of Object.entries({ offsetWidth: 320, offsetHeight: 20 })) {
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => size })
}
const letters = { fontBoundingBoxAscent: 15, fontBoundingBoxDescent: 5 }
const canvas = new Proxy({} as Record<string | symbol, unknown>, {
  get: (own, name) =>
    own[name] ??
    ((text: string) =>
      name === 'measureText' ? { width: 10 * text.length, ...letters } : undefined)
})
vi.stubGlobal(
  'OffscreenCanvas',
  class {
    getContext = () => canvas
  }
)
HTMLCanvasElement.prototype.getContext = (() => canvas) as never
const { Terminal } = await import('@xterm/xterm')
const { keepBar, pageHistory, resizeHistory } = await import('./terminal-reading')

const drawn = () => new Promise((done) => setTimeout(done, 50))
async function terminal() {
  const root = document.createElement('div')
  document.body.append(root)
  const term = new Terminal({ cols: 80, rows: 20, scrollback: 10000 })
  term.open(root)
  const stop = keepBar(term)
  const text = Array.from({ length: 400 }, (_, i) => `${i} ${'x'.repeat(60)}`).join('\r\n')
  await new Promise<void>((done) => term.write(text, done))
  await drawn()
  const page = async (key: string) => {
    pageHistory(term, { key, type: 'keydown' })
    await drawn()
  }
  return { term, page, stop, buffer: term.buffer.active }
}

it('pages from where it stands after a new size, also with nothing printed since', async () => {
  const { term, page, buffer } = await terminal()
  await page('PageUp')
  await page('PageDown')
  for (const cols of [60, 40, 90]) {
    resizeHistory(term, cols, 20)
    await drawn()
    expect(buffer.viewportY).toBe(buffer.baseY)
    await page('PageUp')
    expect(buffer.baseY - buffer.viewportY).toBe(19)
    await page('PageDown')
    expect(buffer.viewportY).toBe(buffer.baseY)
  }
})
it('leaves the lines alone while a program holds back its picture', async () => {
  const { term, page, buffer } = await terminal()
  const write = (text: string) => new Promise<void>((done) => term.write(text, done))
  await page('PageUp')
  await page('PageDown')
  await write('\u001b[?2026h')
  for (const [cols, rows] of [
    [40, 20],
    [40, 12]
  ]) {
    resizeHistory(term, cols, rows)
    await drawn()
    expect(buffer.viewportY).toBe(buffer.baseY)
  }
  // Then it follows on, and pages from there.
  await write('\u001b[?2026l\r\nmore\r\nlines')
  await drawn()
  expect(buffer.viewportY).toBe(buffer.baseY)
  await page('PageUp')
  expect(buffer.baseY - buffer.viewportY).toBe(11)
})
it('pages from where it stands after two pictures held back, each at a new size', async () => {
  const { term, page, buffer } = await terminal()
  const write = (text: string) => new Promise<void>((done) => term.write(text, done))
  await page('PageUp')
  await page('PageDown')
  // There and back: xterm takes the old line number for an unchanged one and leaves its bar.
  for (const rows of [30, 20]) {
    await write('\u001b[?2026h')
    resizeHistory(term, 80, rows)
    await drawn()
    await write('\u001b[?2026l')
    await drawn()
  }
  expect(buffer.viewportY).toBe(buffer.baseY)
  await page('PageUp')
  expect(buffer.baseY - buffer.viewportY).toBe(19)
})
it('keeps the lines being read, and stops with the terminal', async () => {
  const { term, page, stop, buffer } = await terminal()
  for (let i = 0; i < 5; i++) {
    await page('PageUp')
  }
  const line = () => buffer.getLine(buffer.viewportY)!.translateToString(true)
  const read = line().split(' ')[0]
  resizeHistory(term, 40, 20)
  await drawn()
  expect(line().split(' ')[0]).toBe(read)
  const at = buffer.viewportY
  await page('PageUp')
  expect(buffer.viewportY).toBe(at - 19)
  resizeHistory(term, 60, 20)
  stop()
  term.dispose()
  await drawn()
})

const HOLD = '\u001b[?2026h'
const FREE = '\u001b[?2026l'
async function readingAt(line: number) {
  const t = await terminal()
  const write = (text: string) => new Promise<void>((done) => t.term.write(text, done))
  t.term.scrollToLine(line)
  await drawn()
  const top = () => t.buffer.getLine(t.buffer.viewportY)!.translateToString(true).split(' ')[0]
  expect(top()).toBe(`${line}`)
  return { ...t, write, top }
}
const sizes: Record<string, [number, number][]> = {
  narrower: [[40, 20]],
  'much narrower': [[20, 20]],
  wider: [[120, 20]],
  higher: [[80, 35]],
  lower: [[80, 8]],
  'narrower and lower': [[40, 8]],
  'narrower twice': [
    [50, 20],
    [30, 12]
  ],
  'narrower and back': [
    [40, 20],
    [80, 20]
  ]
}
for (const [name, steps] of Object.entries(sizes)) {
  for (const held of [true, false]) {
    it(`keeps the line being read: ${name}, ${held ? 'picture held back' : 'nothing held back'}`, async () => {
      const { term, write, top, page, buffer, stop } = await readingAt(228)
      if (held) {
        await write(HOLD)
      }
      for (const [cols, rows] of steps) {
        resizeHistory(term, cols, rows)
        await drawn()
      }
      await write(`${held ? FREE : ''}\r\nmore`)
      await drawn()
      expect(top()).toBe('228')
      // The bar stands there too: a page key goes on from this line.
      const at = buffer.viewportY
      await page('PageUp')
      expect(buffer.viewportY).toBe(at - (term.rows - 1))
      stop()
      term.dispose()
    })
  }
}
it('goes where the person went while the picture was held back, not back to the old line', async () => {
  const { term, write, buffer } = await readingAt(228)
  await write(HOLD)
  resizeHistory(term, 40, 20)
  term.scrollToLine(30)
  await write(FREE)
  await drawn()
  expect(buffer.viewportY).toBe(30)
})
it('leaves a full screen program alone', async () => {
  const { term, write } = await readingAt(228)
  await write(`${HOLD}\u001b[?1049h`)
  resizeHistory(term, 40, 20)
  await write(`\u001b[Hfull${FREE}`)
  await drawn()
  expect(term.buffer.active.type).toBe('alternate')
  expect(term.buffer.active.viewportY).toBe(0)
  expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('full')
})
it('keeps the line when a full screen program opens after the new size, still held back', async () => {
  const { term, write, top } = await readingAt(228)
  await write(HOLD)
  resizeHistory(term, 40, 20)
  await write(`\u001b[?1049hfull${FREE}`)
  await drawn()
  expect(term.buffer.active.viewportY).toBe(0)
  await write('\u001b[?1049l')
  await drawn()
  expect(top()).toBe('228')
})
