import { afterEach, describe, expect, it, vi } from 'vitest'
import { keepAnswer } from './answer'
import { turnHooks } from './turn-hooks'
import { manager, MIN, t0, world } from './team-world'
import type { Hook } from './program-events'

afterEach(() => vi.useRealTimers())

describe('team reports wait for a real parent hook', () => {
  it('keeps two reports and a result through idle time and restart without a typed wake', () => {
    vi.useFakeTimers({ now: t0 + MIN })
    const c = manager('m')
    const w = world(c)
    keepAnswer(c, 'The appointment is booked.', t0)
    w.tell(c, 'stopped before finishing.')
    w.tell(c, 'was opened again.')
    w.run(t0, t0 + 5 * MIN)
    expect(w.woken).toEqual([])
    expect(w.d.news).toEqual(['m: stopped before finishing.', 'm: was opened again.'])
    const board = JSON.parse(JSON.stringify(w.board))
    const hooks = turnHooks(board, board.nodes[0])
    let receipts: ((sent: boolean) => void)[] = []
    const f = {
      session_id: 'demo',
      hook_event_name: 'UserPromptSubmit',
      delivered: (cb: (sent: boolean) => void) => receipts.push(cb)
    } as Hook
    const first = hooks.start(f)!
    for (const text of [
      'stopped before finishing.',
      'was opened again.',
      'The appointment is booked.'
    ]) {
      expect(first.split(text)).toHaveLength(2)
    }
    receipts.forEach((cb) => cb(false))
    receipts = []
    expect(hooks.start(f)).toBeTruthy()
    receipts.forEach((cb) => cb(true))
    expect(board.nodes[0].news).toBeUndefined()
    const next = hooks.step(f) ?? ''
    expect(next).not.toContain('stopped before finishing.')
    expect(next).not.toContain('was opened again.')
    expect(next).not.toContain('The appointment is booked.')
  })

  it('retains a removed agent report and never consumes it on a nested agent hook', () => {
    const c = manager('m')
    const w = world(c)
    w.tell(c, 'stopped before finishing.')
    w.board.nodes = [w.d]
    const hooks = turnHooks(w.board, w.d)
    const delivered = vi.fn()
    const child = {
      session_id: 'demo',
      agent_id: 'child',
      hook_event_name: 'PostToolUse',
      delivered
    } as Hook
    expect(hooks.step(child) ?? '').not.toContain('stopped before finishing.')
    expect(delivered).not.toHaveBeenCalled()
    expect(w.d.news).toHaveLength(1)
    expect(hooks.step({ ...child, agent_id: undefined })).toContain('m: stopped before finishing.')
    expect(delivered).toHaveBeenCalledOnce()
  })
})
