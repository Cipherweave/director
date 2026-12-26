// A hand-in is one result and one line to the parent, however the turn's end and worker-done fall.
import { expect, it, vi } from 'vitest'
import { keepAnswer, keepHandedIn } from './answer'
import { handIn } from './task'
import { markRead, teamNote } from './team-note'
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

it.each([0, 1000, 60000])(
  'received words are not repeated on hand-in %i ms later, even after restart',
  (gap) => {
    const h = chat('Cake', 'd', { state: 'Working', task: { state: 'open', at: t0 } })
    const w = world(h)
    w.read(t0)
    keepAnswer(h, 'CAKEOK', t0)
    expect(w.read(t0 + 5000)).toContain('CAKEOK')
    const board = JSON.parse(JSON.stringify(w.board))
    const child = board.nodes.find((n: Chat) => n.id === 'Cake')!
    const parent = board.nodes.find((n: Chat) => n.id === 'd')!
    vi.setSystemTime(t0 + 7000 + gap)
    handIn(child, 'CAKEOK')
    const note = teamNote(board, parent, t0 + 10000 + gap)
    expect(note?.text.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- Cake finished.'])
    note?.read()
    expect(teamNote(board, parent, t0 + 70000 + gap)).toBeUndefined()
  }
)

it.each(
  [0, 1000, 4000, 60000].flatMap((gap) =>
    ['Idle', 'Working'].flatMap((state) =>
      [false, true].map((handedFirst) => ({ gap, state, handedFirst }))
    )
  )
)(
  'both orders with a $state parent, $gap ms apart, survive receipt and restart ($handedFirst)',
  ({ gap, state, handedFirst }) => {
    const h = chat('Cake', 'd', { state: 'Working', task: { state: 'open', at: t0 } })
    const w = world(h)
    w.d.state = state as Chat['state']
    w.read(t0)
    vi.setSystemTime(t0)
    if (handedFirst) handIn(h, 'CAKEOK')
    else {
      keepAnswer(h, 'CAKEOK', t0)
      // Its turn is over: at work again, this answer would wait for the hand-in.
      h.state = 'Idle'
    }
    const first = pendingFor(w.board, w.d, t0 + 7000)!
    expect(first.text).toContain('CAKEOK')
    first.sent(t0 + 7000)
    const board = JSON.parse(JSON.stringify(w.board))
    const parent = board.nodes[0]
    const child = board.nodes[1]
    vi.setSystemTime(t0 + 7000 + gap)
    if (handedFirst) keepAnswer(child, 'CAKEOK', t0 + 7000 + gap)
    else handIn(child, 'CAKEOK')
    const next = pendingFor(board, parent, t0 + 10000 + gap)
    expect(next?.text ?? '').not.toContain('CAKEOK')
    if (handedFirst) expect(next).toBeUndefined()
    else {
      expect(next?.text.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- Cake finished.'])
      next?.sent(t0 + 10000 + gap)
    }
    // The actual transcript receipts still find the original result after the hand-in.
    for (const owed of parent.owed ?? []) markRead(board, parent, owed.marks!)
    parent.owed = undefined
    expect(pendingFor(board, parent, t0 + 70000 + gap)).toBeUndefined()
  }
)

it('different words after hand-in remain visible, including the earlier completion', () => {
  const h = chat('Cake', 'd', { task: { state: 'open', at: t0 } })
  const w = world(h)
  w.read(t0)
  vi.setSystemTime(t0)
  handIn(h, 'CAKEOK')
  keepAnswer(h, 'A different result.', t0 + 60000)
  const text = w.read(t0 + 70000)!
  expect(text).toContain('CAKEOK')
  expect(text).toContain('A different result.')
})
