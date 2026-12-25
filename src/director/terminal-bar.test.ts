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
