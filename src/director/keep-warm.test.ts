import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepWarm, pieces } from './keep-warm'

/** Says of every place whether it was looked at. */
function watched<T extends object>(v: T, seen: Set<string>, at = ''): T {
  return new Proxy(v, {
    get(o, key) {
      const inner = Reflect.get(o, key)
      if (typeof key === 'string') {
        seen.add(`${at}/${key}`)
      }
      return inner && typeof inner === 'object'
        ? watched(inner, seen, `${at}/${String(key)}`)
        : inner
    }
  })
}
const board = (nodes = 3, messages = 250) => ({
  areas: [{ checks: [{ text: 'row' }] }],
  nodes: Array.from({ length: nodes }, (_, i) => ({
    id: `n${i}`,
    task: 'words',
    result: { text: 'done', seen: ['a'] },
    messages: Array.from({ length: messages }, (_, k) => ({ from: 'You', text: `message ${k}` })),
    eventIds: ['x', 'y']
  }))
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('one round looks at every place, and stops many times on the way', () => {
  const seen = new Set<string>()
  const stops = [...pieces([watched(board(), seen)])].length
  expect(stops).toBeGreaterThanOrEqual(6)
  for (const place of [
    '/areas/0/checks/0/text',
    ...[0, 1, 2].flatMap((i) => [
      `/nodes/${i}/task`,
      `/nodes/${i}/result/seen/0`,
      `/nodes/${i}/eventIds/1`,
      ...Array.from({ length: 250 }, (_, k) => `/nodes/${i}/messages/${k}/text`)
    ])
  ]) {
    expect(seen).toContain(place)
  }
})

it('changes nothing, and bears a list that changes under it', () => {
  const data = board()
  const before = structuredClone(data)
  const round = pieces([data])
  round.next()
  expect(data).toEqual(before)
  data.nodes[0].messages.length = 10
  data.nodes.splice(1, 1)
  data.nodes.push(...board(2).nodes)
  expect(() => [...round]).not.toThrow()
})

it('a slice is short, the next one goes on where it stopped, and then it begins anew', () => {
  // Each look at the clock is one ms later: a slice ends after four pieces.
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => ++clock)
  const asked = vi.fn(() => [board(4, 250)])
  const stop = keepWarm(() => true, asked)
  expect(asked).not.toHaveBeenCalled()
  vi.advanceTimersByTime(2000)
  const one = clock
  expect(one).toBeLessThanOrEqual(6)
  vi.advanceTimersByTime(2000)
  expect(asked).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(10_000)
  expect(asked.mock.calls.length).toBeGreaterThan(1)
  stop()
  const calls = asked.mock.calls.length
  vi.advanceTimersByTime(60_000)
  expect(asked).toHaveBeenCalledTimes(calls)
})

it('waits half a minute after a piece that had to wait for the disk', () => {
  let clock = 0
  let step = 100
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += step))
  const asked = vi.fn(() => [board(1, 10)])
  const stop = keepWarm(() => true, asked)
  vi.advanceTimersByTime(2000)
  expect(asked).toHaveBeenCalledTimes(1)
  step = 0
  vi.advanceTimersByTime(20_000)
  expect(asked).toHaveBeenCalledTimes(1)
  clock += 30_000
  vi.advanceTimersByTime(4000)
  expect(asked.mock.calls.length).toBeGreaterThan(1)
  stop()
})

it('switched off it looks at nothing, and switched on again it goes on', () => {
  let on = false
  const asked = vi.fn(() => [board()])
  const stop = keepWarm(() => on, asked)
  vi.advanceTimersByTime(20_000)
  expect(asked).not.toHaveBeenCalled()
  on = true
  vi.advanceTimersByTime(2000)
  expect(asked).toHaveBeenCalledTimes(1)
  stop()
})
