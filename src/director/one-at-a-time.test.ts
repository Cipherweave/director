import { expect, it } from 'vitest'
import { oneAtATime } from './one-at-a-time'

function line() {
  const on = { state: 0, sent: [] as number[] }
  return { on, ...oneAtATime(() => on.sent.push(on.state) > 0) }
}

it('keeps one on its way, however many changes come, and then sends the newest', () => {
  const { on, request, taken } = line()
  for (on.state = 1; on.state <= 1000; on.state++) {
    request()
  }
  expect(on.sent).toEqual([1])
  on.state = 1000
  taken()
  expect(on.sent).toEqual([1, 1000])
  taken()
  expect(on.sent).toEqual([1, 1000])
})

it('sends at once to a receiver that keeps up', () => {
  const { on, request, taken } = line()
  for (on.state = 1; on.state <= 5; on.state++) {
    request()
    taken()
  }
  expect(on.sent).toEqual([1, 2, 3, 4, 5])
})

it('ends with the newest state whatever the order of changes and answers', () => {
  let seed = 3
  for (let round = 0; round < 300; round++) {
    const { on, request, taken } = line()
    let open = 0
    for (let i = 0; i < 40; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      const before = on.sent.length
      if (seed > 1e9) {
        on.state++
        request()
      } else if (open) {
        open--
        taken()
      }
      open += on.sent.length - before
      expect(open).toBeLessThanOrEqual(1)
    }
    if (open) {
      taken()
    }
    expect(on.sent.at(-1) ?? 0).toBe(on.state)
  }
})

it('goes on after a window that never answered, and after a send that failed', () => {
  const { on, request, taken } = line()
  request()
  on.state = 7
  request()
  // The window that loads anew asks for its view: that counts as an answer.
  taken()
  expect(on.sent).toEqual([0, 7])
  let broken = true
  let sent = 0
  const other = oneAtATime(() => {
    if (broken) {
      throw new Error('gone')
    }
    return ++sent > 0
  })
  expect(other.request).toThrow('gone')
  broken = false
  other.request()
  expect(sent).toBe(1)
})

it('does not wait for an answer to nothing', () => {
  let changed = false
  let sent = 0
  const { request } = oneAtATime(() => changed && ++sent > 0)
  request()
  changed = true
  request()
  expect(sent).toBe(1)
})

it('still sends the newest after a send that failed, once the next answer comes', () => {
  let broken = false
  let sent = 0
  const { request, taken } = oneAtATime(() => {
    if (broken) {
      throw new Error('gone')
    }
    return ++sent > 0
  })
  request()
  request()
  broken = true
  expect(taken).toThrow('gone')
  broken = false
  taken()
  expect(sent).toBe(2)
})
