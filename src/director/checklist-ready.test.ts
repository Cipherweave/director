// A row is changed by a command of its manager, ends at "finished, waiting for the check", and
// only the Director ticks it done. The app changes none by itself.
import { expect, it } from 'vitest'
import { checklist, tellFailed } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { toCheck } from './item-state'
import { selfSync } from './self-sync'
import { handIn } from './task'
import { turnNote } from './turn-note'
import { item, node, setup } from './keep-list-fixture'
import type { Board, Chat } from './shared'

const run = (board: Board, n: Chat, ...args: string[]) => checklist(board, n, flags(args))
const PROOF = ['--proof', 'Tried it']

it.each(['--done', '--ready'])('%s by a manager or helper is finished, not done', (verb) => {
  for (const who of ['m', 'h'] as const) {
    const c = item('Cake', { state: 'doing' })
    const s = setup([c])
    run(s.board, s[who], verb, 'Cake', ...PROOF)
    expect(c).toMatchObject({ state: 'open', ready: true, checked: 'Tried it' })
    expect(s.mark(c)).toBe('ready')
    expect(toCheck(s.board, s.d)).toEqual([c])
    expect(toCheck(s.board, s.m)).toEqual([])
  }
})

it('needs proof, and nothing still open', () => {
  const c = item('Cake', { waits: 'Sam: the price', state: 'doing' })
  const s = setup([c, item('Flowers')])
  expect(() => run(s.board, s.m, '--done', 'Flowers')).toThrow(/--proof/)
  expect(() => run(s.board, s.m, '--done', 'Cake', ...PROOF)).toThrow(/Still waiting/)
})

it('only the Director ticks done', () => {
  const c = item('Cake', { state: 'doing' })
  const s = setup([c])
  run(s.board, s.m, '--done', 'Cake', ...PROOF)
  run(s.board, s.d, '--done', 'Cake', ...PROOF)
  expect(c).toMatchObject({ state: 'done', proof: 'Tried it' })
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

it('a hand-in and the pass after every command change no row', () => {
  const c = item('Cake')
  const s = setup([c])
  itemFor(s.board, s.m, { item: 'Cake' })(s.h)
  const before = structuredClone(c)
  handIn(s.h, 'Baked', { build: 'abc1234', proof: 'Tasted' })
  selfSync(s.board)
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

it('tells the manager who works with no row and which row has nobody', () => {
  const c = item('Cake', { state: 'doing' })
  const s = setup([c, item('Flowers', { state: 'doing', given: ['Gone'] })])
  s.m.state = 'Idle'
  const note = turnNote(s.board, s.m)!
  expect(note).toContain('Working with no row in progress: “Ana”')
  expect(note).toContain('In progress with nobody on it: “Cake”, “Flowers”')
  itemFor(s.board, s.m, { items: ['Cake', 'Flowers'] })(s.h)
  expect(turnNote(s.board, s.m) ?? '').not.toMatch(/no row|nobody/)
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
  selfSync(s.board)
  // The hand-in closes nothing: the manager reads it and marks the row.
  expect(c).toMatchObject({ state: 'doing' })
  expect(turnNote(s.board, s.m)).toContain('In progress with nobody on it: “Cake”')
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
