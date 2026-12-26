import { describe, expect, it, vi } from 'vitest'
import { keepAnswer } from './answer'
import { wakeIdle } from './wake-idle'
import { chat, manager, MIN, t0, world } from './team-world'

const idle = { interactive: false, completedTurn: true, end: t0 }
const view = (w: ReturnType<typeof world>) => ({ board: w.board, settings: {} }) as never
const sent = () => vi.fn()

describe('a structured session at rest is sent what the app has for it', () => {
  it('wakes a manager once when its helper has answered', () => {
    const m = manager('m', idle)
    const h = chat('h', 'm', { ...idle, task: { state: 'open', at: t0 } as never })
    const w = world(m, h)
    keepAnswer(h, 'BANANA', t0)
    const say = sent()
    wakeIdle(
      view(w),
      () => false,
      say,
      () => {},
      t0 + MIN
    )
    expect(say).toHaveBeenCalledTimes(1)
    expect(say.mock.calls[0][0]).toBe(m)
    expect(say.mock.calls[0][1]).toContain('BANANA')
    wakeIdle(
      view(w),
      () => false,
      say,
      () => {},
      t0 + 2 * MIN
    )
    expect(say).toHaveBeenCalledTimes(1)
  })
  it('sends the open-task reminder to a helper at rest and clears it', () => {
    const h = chat('h', 'd', { ...idle, reminder: 'Your task is still open' })
    const w = world(h)
    const say = sent()
    wakeIdle(
      view(w),
      () => false,
      say,
      () => {},
      t0 + MIN
    )
    expect(say).toHaveBeenCalledWith(h, 'Your task is still open', 'Director app')
    expect(h.reminder).toBeUndefined()
  })
  it('never types into a terminal, a working agent or one with a question', () => {
    const a = chat('a', 'd', { ...idle, interactive: true, reminder: 'x' })
    const b = chat('b', 'd', { ...idle, state: 'Working', reminder: 'x' })
    const c = chat('c', 'd', { ...idle, question: true, reminder: 'x' })
    const w = world(a, b, c)
    const say = sent()
    wakeIdle(
      view(w),
      () => false,
      say,
      () => {},
      t0 + MIN
    )
    expect(say).not.toHaveBeenCalled()
  })
})
