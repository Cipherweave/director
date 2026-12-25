import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { lastSign, sizeSign, sizedText, terminalGrid, withoutSigns } from './terminal-grid'

it('keeps the first of 10,000 rows printed before a background terminal is shown', async () => {
  const grid = terminalGrid()
  grid.resize('director', { action: 'size', x: 108, y: 41 })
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
  grid.resize('根', { action: 'size', x: 147, y: 58 })
  grid.start('équipe', true)
  grid.resize('équipe', { action: 'size', x: 68, y: 33 }, 'guest')
  grid.resize('équipe', { action: 'size', x: 0, y: 11 })
  grid.start('助手', true)
  expect(grid.current('助手')).toEqual([147, 58])
  expect(grid.current('équipe')).toEqual([68, 33])
  grid.close('équipe')
  expect(grid.current('équipe')).toBeUndefined()
})

const at = (x: number, y: number) => ({ action: 'size', x, y })
it('fits the smallest window that shows the terminal now, and grows back when it stops', () => {
  const grid = terminalGrid()
  expect(grid.resize('a', at(160, 60))).toEqual([160, 60])
  expect(grid.resize('a', at(100, 80), 'laptop')).toEqual([100, 60])
  // The larger one moves: nothing changes for the program.
  expect(grid.resize('a', at(170, 60))).toBeUndefined()
  // Out of sight, or gone for good.
  expect(grid.resize('a', at(0, 0), 'laptop')).toEqual([170, 60])
  grid.resize('a', at(100, 30), 'laptop')
  grid.resize('b', at(90, 30), 'laptop')
  expect(grid.leave('laptop')).toEqual([['a', [170, 60]]])
  // Nobody looks: the program keeps the size it has.
  expect(grid.resize('a', at(0, 0))).toBeUndefined()
  expect(grid.current('a')).toEqual([170, 60])
  expect(grid.current('b')).toEqual([90, 30])
})
it('says the size at its place in the text, and nothing to a terminal that does not know the sign', async () => {
  const text = `one${sizeSign([90, 30])}two${sizeSign([80, 20])}three`
  expect(sizedText(text)).toEqual([
    { text: 'one', size: [90, 30] },
    { text: 'two', size: [80, 20] },
    { text: 'three', size: undefined }
  ])
  expect(sizedText('plain')).toEqual([{ text: 'plain' }])
  expect(lastSign(text)).toBe(sizeSign([80, 20]))
  const term = new Terminal({ cols: 40, rows: 5, allowProposedApi: true })
  await new Promise<void>((done) => term.write(text, done))
  expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('onetwothree')
  term.dispose()
})
it('is never squeezed under 30 by 16 by a small window, and a window alone has its own size', () => {
  const grid = terminalGrid()
  expect(grid.resize('a', at(25, 9), 'small')).toEqual([25, 9])
  expect(grid.resize('a', at(160, 60))).toEqual([30, 16])
  expect(grid.resize('a', at(28, 60))).toEqual([28, 16])
  expect(grid.resize('a', at(0, 0))).toEqual([25, 9])
})
it('lets no program say a size, in whatever parts it prints the sign', () => {
  const sign = sizeSign([1, 1])
  const twice = `${sign.slice(0, 4)}${sign}${sign.slice(4)}`
  for (const text of [sign, twice, `a${sign}b${sign}`]) {
    for (let cut = 0; cut <= text.length; cut++) {
      const clean = withoutSigns()
      const got = clean(text.slice(0, cut)) + clean(text.slice(cut)) + clean('.')
      expect(sizedText(got)).toHaveLength(1)
      expect(got.replaceAll('-', '')).toBe(`${text}.`)
    }
  }
  const clean = withoutSigns()
  expect(clean('box\u001b') + clean('[2Jdrawn')).toBe('box\u001b[2Jdrawn')
})
