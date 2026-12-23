import { afterEach, expect, test, vi } from 'vitest'
import { board as fixtureBoard } from './free-work-fixture'
const board: typeof fixtureBoard = (...args) => {
  const b = fixtureBoard(...args)
  b.nodes.forEach((n, i) => {
    n.name ??= `Agent ${i}`
  })
  return b
}
import { readBoard, rememberSnapshot } from './board-index'
import { itemOwner, itemMark, atWork } from './item-state'
import { waitOver } from './self-sync'

afterEach(() => vi.useRealTimers())
const fixture = () =>
  board(
    [{ id: 'task', state: 'doing', assignee: 'h1', given: ['h1'] }],
    [
      { id: 'h1', name: 'First', parent: 'm', state: 'Working' },
      { id: 'h2', name: 'Second', parent: 'm', state: 'Idle' },
      { id: 'other', name: 'Other', parent: 'd', kept: true, state: 'Idle' }
    ]
  )

test('owner follows an in-place assignment change within one batch', () => {
  const b = fixture(),
    a = b.areas[0],
    c = a.checks[0]
  readBoard(b, () => {
    expect(itemOwner(b, a, c)?.id).toBe('h1')
    c.assignee = 'h2'
    c.given = ['h2']
    expect(itemOwner(b, a, c)?.id).toBe('h2')
  })
})
test('mark follows an in-place completion within one batch', () => {
  const b = fixture(),
    a = b.areas[0],
    c = a.checks[0]
  readBoard(b, () => {
    expect(itemMark(b, a, c)).toBe('doing')
    c.state = 'done'
    expect(itemMark(b, a, c)).toBe('done')
  })
})
test('working parent follows an in-place reparent within one batch', () => {
  const b = fixture(),
    child = b.nodes.find((n) => n.id === 'h1')!
  readBoard(b, () => {
    expect(atWork(b, 'm')).toBe(true)
    child.parent = 'other'
    expect(atWork(b, 'm')).toBe(false)
    expect(atWork(b, 'other')).toBe(true)
  })
})
test('snapshot owner follows mutation between two batches', () => {
  const b = fixture(),
    a = b.areas[0],
    c = a.checks[0]
  rememberSnapshot(b)
  expect(itemOwner(b, a, c)?.id).toBe('h1')
  c.assignee = 'h2'
  c.given = ['h2']
  expect(itemOwner(b, a, c)?.id).toBe('h2')
})
test('an async continuation gets a fresh ordinary index', async () => {
  const b = fixture(),
    a = b.areas[0],
    c = a.checks[0]
  await readBoard(b, async () => {
    expect(itemMark(b, a, c)).toBe('doing')
    await Promise.resolve()
    c.state = 'done'
    expect(itemMark(b, a, c)).toBe('done')
  })
})
test('question mark notices askedAt crossing the four-second boundary within a batch', () => {
  vi.useFakeTimers()
  vi.setSystemTime(10000)
  const b = board(
      [{ id: 'task', state: 'doing', given: ['h'] }],
      [
        {
          id: 'h',
          name: 'Helper',
          parent: 'm',
          state: 'Waiting for you',
          question: true,
          askedAt: 6001
        }
      ]
    ),
    a = b.areas[0],
    c = a.checks[0]
  readBoard(b, () => {
    expect(itemMark(b, a, c)).toBe('started')
  })
  vi.setSystemTime(10001)
  readBoard(b, () => {
    expect(itemMark(b, a, c)).toBe('asks')
  })
})
test('command mark notices heard crossing one hour within a batch', () => {
  vi.useFakeTimers()
  vi.setSystemTime(3600000)
  const b = board(
      [{ id: 'task', state: 'doing', assignee: 'm' }],
      [{ id: 'p', name: 'Command', parent: 'm', helper: 'Process', state: 'Working', heard: 1 }]
    ),
    a = b.areas[0],
    c = a.checks[0]
  readBoard(b, () => {
    expect(itemMark(b, a, c)).toBe('doing')
  })
  vi.setSystemTime(3600001)
  readBoard(b, () => {
    expect(itemMark(b, a, c)).toBe('started')
  })
})
test('time waits expire on a second read within a batch', () => {
  const deadline = Date.parse('2026-12-22T20:00:00Z')
  const b = board([
      {
        id: 'task',
        state: 'doing',
        assignee: 'm',
        waitsBy: 'm',
        waitsAt: 1,
        waits: 'until 2026-12-22T20:00:00Z'
      }
    ]),
    a = b.areas[0],
    c = a.checks[0]
  readBoard(b, () => {
    expect(waitOver(b, a, c, deadline - 1)).toBeUndefined()
    expect(waitOver(b, a, c, deadline)).toBe('its time came')
  })
})
