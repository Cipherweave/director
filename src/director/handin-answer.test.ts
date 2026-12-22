// A hand-in is one result and one line to the parent, however the turn's end and worker-done fall.
import { expect, it, vi } from 'vitest'
import { keepAnswer, keepHandedIn } from './answer'
import { handIn } from './task'
import { pendingFor } from './wake-idle'
import { chat, MIN, t0, world } from './team-world'
import type { Chat } from './shared'

it('a hand-in note that leaves out the answer keeps that answer as its own', () => {
  const n = { result: { text: 'MANGO', at: 1 } } as Chat
  keepHandedIn(n, 'Read Director orchestration help, no work item', 2)
  expect(n.answers?.map((a) => a.text)).toEqual(['MANGO'])
  expect(n.result).toMatchObject({
    text: 'Read Director orchestration help, no work item',
    handed: true
  })
})

it('a note that already carries the answer is the only result', () => {
  const n = { result: { text: 'BANANA', at: 1 } } as Chat
  keepHandedIn(n, 'Done: BANANA', 2)
  expect(n.result?.text).toBe('Done: BANANA')
  expect(n.answers).toBeUndefined()
})

function cake() {
  const h = chat('Cake', 'd', { task: { state: 'open', at: t0 } })
  const w = world(h)
  w.read(t0)
  /** What `worker-done` does, in its order. */
  const done = (at: number) => {
    vi.setSystemTime(at)
    handIn(h, 'CAKEOK')
    keepHandedIn(h, 'CAKEOK', at)
  }
  const note = (now: number) => {
    const pending = pendingFor(w.board, w.d, now)
    pending?.sent(now)
    return pending?.text.split('\n').filter((l) => l.startsWith('- ')) ?? []
  }
  return { h, done, note }
}

it('worker-done, then the turn ends: one line, the finished one', () => {
  const { h, done, note } = cake()
  done(t0)
  keepAnswer(h, 'CAKEOK', t0 + 3000)
  expect(note(t0 + 20000)).toEqual([expect.stringContaining('Cake finished')])
  expect(note(t0 + MIN)).toEqual([])
})

it.each([1000, 4000])('the turn ends, worker-done %i ms later: one line', (later) => {
  const { h, done, note } = cake()
  keepAnswer(h, 'CAKEOK', t0)
  done(t0 + later)
  expect(note(t0 + 20000)).toEqual([expect.stringContaining('Cake finished')])
})

it('a different answer before the hand-in keeps its own line, oldest first', () => {
  const { h, done, note } = cake()
  keepAnswer(h, 'The oven is still warming.', t0)
  done(t0 + 2000)
  const lines = note(t0 + 20000)
  expect(lines).toEqual([
    expect.stringContaining('Cake answered'),
    expect.stringContaining('Cake finished')
  ])
  expect(lines[0]).toContain('The oven is still warming.')
  expect(lines[1]).not.toContain('oven')
})

it('an answer already received is not told again with the hand-in', () => {
  const { h, done, note } = cake()
  keepAnswer(h, 'The oven is still warming.', t0)
  expect(note(t0 + 10000)).toHaveLength(1)
  done(t0 + 45000)
  const lines = note(t0 + MIN)
  expect(lines).toEqual([expect.stringContaining('Cake finished')])
  expect(lines[0]).not.toContain('oven')
})
