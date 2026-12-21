import { expect, it, vi } from 'vitest'
import { firstTasks } from './first-task'
import type { Chat } from './shared'

const helper = (more: Partial<Chat> = {}) =>
  ({
    id: 'h',
    name: 'h',
    parent: 'd',
    state: 'Starting',
    first: { text: 'job', at: 0 },
    ...more
  }) as Chat
const at = (n: Chat, ...times: number[]) => {
  const act = { again: vi.fn(), tell: vi.fn() }
  times.forEach((t) => firstTasks([n], t, act))
  return [act.again.mock.calls.length, act.tell.mock.calls.length]
}

it('a task not taken is given once more, then the parent is told once', () => {
  expect(at(helper({ ready: true }), 29000)).toEqual([0, 0])
  expect(at(helper({ ready: true }), 31000)).toEqual([1, 0])
  expect(
    at(helper({ outgoing: { text: 'job', from: 'd', failed: true } }), 31000, 62000, 99000)
  ).toEqual([1, 1])
})
it('a slow start has longer, an open question is no silence', () => {
  expect(at(helper(), 31000, 80000)).toEqual([0, 0])
  expect(at(helper(), 91000)).toEqual([1, 0])
  expect(at(helper({ question: true }), 31000, 200000)).toEqual([0, 0])
})
it('nothing once it was taken, paused by a person or removed', () => {
  expect(at(helper({ first: undefined }), 1e9)).toEqual([0, 0])
  expect(at(helper({ state: 'Paused', held: true }), 1e9)).toEqual([0, 0])
  expect(at(helper({ archived: true }), 1e9)).toEqual([0, 0])
})
