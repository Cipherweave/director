import { expect, it } from 'vitest'
import { roomBook } from './room'
import type { AgentLoad } from '../shared/agent-map/resources'
const mib = 1024 ** 2
const agent = (id: string, since: number): AgentLoad => ({
  id,
  name: id,
  since,
  memory: 100 * mib,
  measured: true,
  cpu: 0,
  side: 'own',
  processes: []
})
it('settles the matching row only, and counts its startup peak once across fresh readings', () => {
  const book = roomBook()
  const a = book.start({ id: 'a' }, 0)
  book.start({ id: 'b' }, 1)
  book.peak('b', {})
  book.reading(10, [agent('b', 2)])
  expect(book.flying()).toBe(1)
  expect(book.need({}, 10).growth).toEqual({ own: 3216 * mib, ubuntu: 0 })
  expect(book.need({ id: 'a' }, 10).growth).toEqual({ own: 2716 * mib, ubuntu: 0 })
  book.reading(90000, [agent('b', 2)])
  expect(book.flying()).toBe(1)
  expect(book.need({}, 90000).growth?.own).toBe(3216 * mib)
  book.release(a)
  book.peak('b')
  expect(book.need({}, 90000).growth?.own).toBe(400 * mib)
})
it('a restarted chat keeps its reservation until its new process is seen', () => {
  const book = roomBook()
  book.start({ id: 'a' }, 0)
  book.reading(10, [agent('a', 1)])
  expect(book.flying()).toBe(0)
  book.start({ id: 'a' }, 20)
  book.reading(30, [agent('a', 1)])
  expect(book.flying()).toBe(1)
  book.reading(40, [agent('a', 21)])
  expect(book.flying()).toBe(0)
  expect(book.runs.get('a')?.since).toBe(21)
  expect(book.need({}, 40).growth?.own).toBe(400 * mib)
})

it('keeps a replacement reserved when it takes the old chat identity before a new reading', () => {
  const book = roomBook()
  book.reading(10, [agent('manager', 1)])
  book.start({ id: 'candidate' }, 20)
  book.peak('candidate', {})
  book.transfer('candidate', 'manager')
  book.reading(30, [agent('manager', 1)])
  expect(book.flying()).toBe(1)
  book.reading(40, [agent('manager', 21)])
  expect(book.flying()).toBe(0)
  expect(book.need({}, 40).growth?.own).toBe(2716 * mib)
  book.peak('manager')
  expect(book.need({}, 40).growth?.own).toBe(400 * mib)
})
