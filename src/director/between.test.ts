import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setDue } from './between'
import { hooksOf } from './hooks'
import { initial } from './preferences'
import type { Hook } from './program-events'
import type { Hold } from './tight'
import { makeChat } from './workers'
import type { View } from './shared'

const hook = (hook_event_name: string, tool_use_id: string, more: Partial<Hook> = {}): Hook => ({
  hook_event_name,
  session_id: 's',
  tool_use_id,
  tool_name: 'Bash',
  ...more
})
function stand() {
  const boss = makeChat('Web pages', 'claude', '')
  const a = makeChat('Ana', 'claude', '', boss)
  const b = makeChat('Ben', 'claude', '', boss)
  const view = {
    folder: '/demo',
    settings: initial,
    board: { nodes: [boss, a, b], areas: [], run: 'r' }
  } as unknown as View
  const log: string[] = []
  const due = (n: typeof a, why: Hold['why'] = 'memory') => ({
    hold: { id: n.id, at: Date.now(), why, words: 'Paused: memory is short' },
    take: () => log.push(`take ${n.name}`),
    close: () => log.push(`close ${n.name}`)
  })
  return { view, a, b, log, due, at: (n: typeof a) => hooksOf(view, n) }
}

describe('a helper that goes from step to step rests between two of them', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    setDue([])
    vi.useRealTimers()
  })
  it('its next step does not run, and its program closes after the answer', async () => {
    const { a, log, due, at } = stand()
    const t = at(a)
    t.note(hook('PreToolUse', '1'))
    setDue([due(a)])
    expect(log).toEqual([])
    t.note(hook('PostToolUse', '1'))
    t.note(hook('PreToolUse', '2'))
    expect(await t.edit(hook('PreToolUse', '2'))).toMatchObject({
      deny: expect.stringMatching(/^Paused: memory is short\. This step did not run\./)
    })
    expect(log).toEqual(['take Ana'])
    // One more asked in the same breath does not run either.
    t.note(hook('PreToolUse', '3'))
    expect(await t.edit(hook('PreToolUse', '3'))).toHaveProperty('deny')
    await vi.advanceTimersByTimeAsync(400)
    expect(log).toEqual(['take Ana', 'close Ana'])
  })
  it('never while another step, a sub agent or a background command of it runs', async () => {
    const { a, log, due, at } = stand()
    const t = at(a)
    setDue([due(a)])
    t.note(hook('PreToolUse', 'build'))
    t.note(hook('PreToolUse', '2'))
    expect(await t.edit(hook('PreToolUse', '2'))).toBeUndefined()
    t.note(hook('PostToolUse', 'build'))
    t.note(hook('PostToolUse', '2'))
    t.note(hook('PreToolUse', '3', { agent_id: 'x' }))
    expect(await t.edit(hook('PreToolUse', '3', { agent_id: 'x' }))).toBeUndefined()
    t.note(hook('PostToolUse', '3'))
    a.tasks = 1
    t.note(hook('PreToolUse', '4'))
    expect(await t.edit(hook('PreToolUse', '4'))).toBeUndefined()
    expect(log).toEqual([])
  })
  it('for memory only the first of those that were due; a plan used up holds each', async () => {
    const { a, b, log, due, at } = stand()
    setDue([due(a), due(b)])
    expect(await at(a).edit(hook('PreToolUse', '1'))).toHaveProperty('deny')
    expect(await at(b).edit(hook('PreToolUse', '1'))).toBeUndefined()
    await vi.advanceTimersByTimeAsync(400)
    setDue([due(a, 'limits'), due(b, 'limits')])
    expect(await at(a).edit(hook('PreToolUse', '2'))).toHaveProperty('deny')
    expect(await at(b).edit(hook('PreToolUse', '2'))).toHaveProperty('deny')
    expect(log).toEqual(['take Ana', 'close Ana', 'take Ana', 'take Ben'])
    await vi.advanceTimersByTimeAsync(400)
  })
  it('not when the last look is old, the look no longer names it, or it was turned off', async () => {
    const { view, a, log, due, at } = stand()
    const step = () => at(a).edit(hook('PreToolUse', '1'))
    setDue([due(a)])
    vi.advanceTimersByTime(16000)
    expect(await step()).toBeUndefined()
    setDue([due(a)])
    setDue([])
    expect(await step()).toBeUndefined()
    setDue([due(a)])
    view.settings = { ...initial, team: 'tell' }
    expect(await step()).toBeUndefined()
    expect(log).toEqual([])
  })
})
