import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { terminalGrid } from './terminal-grid'

it('keeps the first of 10,000 rows printed before a background terminal is shown', async () => {
  const grid = terminalGrid()
  grid.resize('director', { action: 'size', x: 108, y: 41 }, true)
  const initial = grid.start('pages', true)
  // A program that wraps its own output makes permanent line breaks at the host width.
  const line = 'Résumé '.padEnd(98, '.')
  const width = initial?.x ?? 80
  const wrap = new RegExp(`.{1,${width}}`, 'g')
  const printed = Array.from({ length: 10000 }, (_, i) =>
    `${line}${i + 1}`.match(wrap)!.join('\r\n')
  ).join('\r\n')
  const [cols, rows] = grid.current('pages') ?? [80, 24]
  const term = new Terminal({ cols, rows, scrollback: 10000, allowProposedApi: true })
  try {
    await new Promise<void>((done) => term.write(printed, done))
    term.resize(108, 41)
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(`${line}1`)
    expect(term.buffer.active.getLine(9999)?.translateToString(true)).toBe(`${line}10000`)
  } finally {
    term.dispose()
  }
})

it('keeps each screen’s own size for replay when a guest resizes another one', () => {
  const grid = terminalGrid()
  grid.resize('根', { action: 'size', x: 147, y: 58 }, true)
  grid.start('équipe', true)
  grid.resize('équipe', { action: 'size', x: 68, y: 33 }, false)
  grid.resize('équipe', { action: 'size', x: 0, y: 11 }, true)
  grid.start('助手', true)
  expect(grid.current('助手')).toEqual([147, 58])
  expect(grid.current('équipe')).toEqual([68, 33])
  grid.close('équipe')
  expect(grid.current('équipe')).toBeUndefined()
})
