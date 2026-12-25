// Text and the size it was printed for stay together, whatever comes at once.
import { Terminal } from '@xterm/headless'
import { expect, it, vi } from 'vitest'
import { sizedWriter } from './sized-writer'
import { sizeSign } from './terminal-grid'

function window80(take?: () => void) {
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  const sizes: number[] = []
  const writer = sizedWriter(term, ([cols, rows]) => {
    take?.()
    sizes.push(cols)
    term.resize(cols, rows)
  })
  const line = (n: number) => term.buffer.active.getLine(n)?.translateToString(true)
  const all = (text: string) => new Promise<void>((done) => writer.write(text, true, done))
  return { term, writer, sizes, line, all }
}
it('text after a size is drawn at that size', async () => {
  const { line, all } = window80()
  await all(`${'a'.repeat(50)}\u001b[2J\u001b[H${sizeSign([40, 10])}${'b'.repeat(50)}`)
  expect([line(0), line(1)]).toEqual(['b'.repeat(40), 'b'.repeat(10)])
})
it('of several sizes at once the last one holds', async () => {
  const { term, all } = window80()
  await all(`x${sizeSign([50, 20])}y${sizeSign([60, 21])}z${sizeSign([70, 22])}`)
  expect([term.cols, term.rows]).toEqual([70, 22])
})
it('keeps the order over messages, and says each one is drawn after all of it', async () => {
  const { term, writer, all } = window80()
  const done: string[] = []
  writer.write(sizeSign([120, 40]), true, () => done.push(`first ${term.cols}`))
  writer.then(() => done.push('second'))
  await all(`x${sizeSign([100, 40])}`)
  expect(done).toEqual(['first 120', 'second'])
  expect(term.cols).toBe(100)
})
it('does not hold up the window for a flood of sizes', async () => {
  const slow = 20
  const { term, sizes, all } = window80(() => {
    const until = performance.now() + slow
    while (performance.now() < until) {}
  })
  await all(Array.from({ length: 300 }, (_, i) => `x${sizeSign([60 + (i % 90), 20])}`).join(''))
  expect(sizes.length).toBeLessThan(10)
  expect(term.cols).toBe(60 + (299 % 90))
})
it('leaves a text alone that may hold no sizes, and stops with its window', async () => {
  const { term, writer } = window80()
  await new Promise<void>((done) => writer.write(sizeSign([50, 20]), false, done))
  expect(term.cols).toBe(80)
  const late = vi.fn()
  writer.write(sizeSign([50, 20]), true, late)
  writer.end()
  await new Promise((done) => setTimeout(done, 50))
  expect(late).not.toHaveBeenCalled()
  expect(term.cols).toBe(80)
})
