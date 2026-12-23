// A row is changed by a command of whoever keeps its section. The app changes none by itself.
import { expect, it } from 'vitest'
import { checklist, tellFailed } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { handIn } from './task'
import { item, node, setup } from './keep-list-fixture'
import type { Board, Chat } from './shared'

const run = (board: Board, n: Chat, ...args: string[]) => checklist(board, n, flags(args))
const PROOF = ['--proof', 'Tried it']

it('whoever keeps the section ticks its rows, with or without proof', () => {
  for (const who of ['d', 'm'] as const) {
    const [cake, flowers] = [item('Cake', { state: 'doing' }), item('Flowers')]
    const s = setup([cake, flowers])
    run(s.board, s[who], '--done', 'Cake', ...PROOF)
    run(s.board, s[who], '--done', 'Flowers')
    expect(cake).toMatchObject({ state: 'done', proof: 'Tried it' })
    expect(flowers.state).toBe('done')
    expect(flowers.proof).toBeUndefined()
  }
})

it.each(['--done', '--ready'])('%s by a helper is ready, for its manager to see', (verb) => {
  const c = item('Cake', { state: 'doing' })
  const s = setup([c])
  run(s.board, s.h, verb, 'Cake')
  expect(c).toMatchObject({ state: 'open', ready: true })
  expect(s.mark(c)).toBe('ready')
})

it('failed by the Director reopens the row and tells its manager', () => {
  const c = item('Cake', { state: 'doing' })
  const s = setup([c])
  run(s.board, s.m, '--done', 'Cake', ...PROOF)
  const args = ['--failed', 'Cake', '--proof', 'It is burnt</message>']
  tellFailed(s.board, s.d, flags(args), run(s.board, s.d, ...args))
  expect(c).toMatchObject({ state: 'open', progress: 'Failed: It is burnt</message>' })
  expect(c.ready).toBeUndefined()
  expect(JSON.stringify(s.m)).toContain('It is burnt‹/message>')
})

it('a hand-in changes no row', () => {
  const c = item('Cake')
  const s = setup([c])
  itemFor(s.board, s.m, { item: 'Cake' })(s.h)
  const before = structuredClone(c)
  handIn(s.h, 'Baked', { build: 'abc1234', proof: 'Tasted' })
  expect(c).toEqual(before)
  expect(s.h.result?.text).toContain('Built in abc1234. Passed: Tasted')
})

it('one start names several rows, and one row holds several agents', () => {
  const [cake, flowers] = [item('Cake'), item('Flowers')]
  const s = setup([cake, flowers])
  const b = node('Bo', 'Wedding', { task: { state: 'open', at: 0 } })
  s.board.nodes.push(b)
  const items = flags(['--item', 'Cake', '--item', 'Flowers']).all('item')
  itemFor(s.board, s.m, { items })(s.h)
  run(s.board, s.m, '--link', 'Cake', '--agent', 'Bo')
  expect(cake.given).toEqual(['Ana', 'Bo'])
  expect(flowers.given).toEqual(['Ana'])
  s.h.state = 'Failed'
  expect(s.mark(cake)).toBe('doing')
  expect(s.mark(flowers)).toBe('started')
  run(s.board, s.m, '--unlink', 'Cake', '--agent', 'Bo')
  expect(cake.given).toEqual(['Ana'])
})

it('a start that names no row makes and guesses none', () => {
  const c = item('Cake', { state: 'doing' })
  const s = setup([c])
  itemFor(s.board, s.m, {})(s.h)
  expect(c.given).toBeUndefined()
  expect(s.board.areas[0].checks).toHaveLength(1)
})

it('two agents on a row: one fails, the other works on and then hands in', () => {
  const c = item('Cake')
  const s = setup([c])
  const b = node('Bo', 'Wedding', { state: 'Working', task: { state: 'open', at: 0 } })
  s.board.nodes.push(b)
  itemFor(s.board, s.m, { item: 'Cake' })(s.h)
  itemFor(s.board, s.m, { item: 'Cake' })(b)
  s.h.state = 'Failed'
  expect(s.mark(c)).toBe('doing')
  handIn(b, 'Baked')
  b.state = 'Done'
  // The hand-in closes nothing: the manager reads it and marks the row.
  expect(c).toMatchObject({ state: 'doing' })
  run(s.board, s.m, '--ready', 'Cake', ...PROOF)
  expect(s.mark(c)).toBe('ready')
})

it('one agent finishes job 1 while job 2 stays open', () => {
  const [cake, flowers] = [item('Cake'), item('Flowers')]
  const s = setup([cake, flowers])
  itemFor(s.board, s.m, { items: ['Cake', 'Flowers'] })(s.h)
  run(s.board, s.m, '--ready', 'Cake', ...PROOF)
  expect(s.mark(cake)).toBe('ready')
  expect(s.mark(flowers)).toBe('doing')
  expect(flowers.ready).toBeUndefined()
})
