import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { pageHistory, readingPlace, resizeHistory, resumeReading } from './terminal-reading'

it('keeps the row being read through output and replay without taking over a full screen program', async () => {
  const term = new Terminal({ cols: 96, rows: 12, scrollback: 10000, allowProposedApi: true })
  const write = (text: string) => new Promise<void>((done) => term.write(text, done))
  const rows = Array.from({ length: 90 }, (_, i) => `Página ${i + 1}`).join('\r\n')
  const first = () =>
    term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true)
  const up = { key: 'PageUp', type: 'keydown' }
  try {
    await write(rows)
    expect(pageHistory(term, up)).toBe(true)
    expect(first()).toBe('Página 68')
    const place = readingPlace(term)!
    await write('\r\nOtra línea')
    expect(first()).toBe('Página 68')
    term.reset()
    await write(rows)
    resumeReading(term, place)
    expect(first()).toBe('Página 68')
    expect(pageHistory(term, { key: 'PageDown', type: 'keydown' })).toBe(true)
    expect(first()).toBe('Página 79')
    term.reset()
    await write(rows.replaceAll('Página', 'Page'))
    resumeReading(term, place)
    expect(first()).toBe('Page 79')
    await write('\x1b[?1049h\x1b[?1003h')
    expect(pageHistory(term, up)).toBe(false)
  } finally {
    term.dispose()
  }
})

it('keeps the same line at the top when long rows wrap and unwrap again', async () => {
  const term = new Terminal({ cols: 100, rows: 24, scrollback: 10000, allowProposedApi: true })
  const rows = Array.from({ length: 9800 }, (_, i) => `Row ${i + 1}`.padEnd(86, '.'))
  const first = () =>
    term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true)
  try {
    await new Promise<void>((done) => term.write(rows.join('\r\n'), done))
    term.scrollToLine(112)
    const place = readingPlace(term)!
    resizeHistory(term, 58, 16)
    expect(first()).toMatch(/^Row 113\./)
    term.scrollToBottom()
    resumeReading(term, place)
    expect(first()).toMatch(/^Row 113\./)
    resizeHistory(term, 100, 24)
    expect(first()).toMatch(/^Row 113\./)
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toMatch(/^Row 1\./)
  } finally {
    term.dispose()
  }
})
