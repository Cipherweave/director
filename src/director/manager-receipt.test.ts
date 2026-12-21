import { describe, expect, it } from 'vitest'
import { keepAnswer, keepHandedIn } from './answer'
import { output, reflect } from './stream'
import { reopen } from './task'
import { handIn } from './hand-in'
import type { Chat, View } from './shared'

const report = 'The catalog was checked and all missing books were recorded.'
const manager = () =>
  ({
    id: 'm',
    name: 'Library',
    parent: 'd',
    agent: 'claude',
    kept: true,
    state: 'Idle',
    messages: []
  }) as unknown as Chat

describe('a kept manager hands in a result', () => {
  it.each(['claude', 'codex'] as const)(
    'keeps the explicit receipt after %s ends the turn',
    (agent) => {
      const n = manager()
      n.agent = agent
      keepHandedIn(n, report, 1)
      output(n, { done: true, ended: { answer: 'Finished.' } })
      expect(n.result).toMatchObject({ text: report, at: 1, handed: true })
      expect(n.task).toBeUndefined()
    }
  )

  it('accepts the next assigned result in the same manager chat', () => {
    const n = manager()
    keepHandedIn(n, report, 1)
    reopen(n, 'Director')
    keepAnswer(n, 'The next shelf is checked.', 2)
    expect(n.result?.text).toBe('The next shelf is checked.')
  })

  it('accepts a new result after the person starts a turn directly in Terminal', () => {
    const n = manager()
    keepHandedIn(n, report, 1)
    reflect({} as View, n, { user: 'Check the next shelf.' })
    keepAnswer(n, 'The next shelf is checked.', 2)
    expect(n.result?.text).toBe('The next shelf is checked.')
  })

  it('accepts a new result after a queued assignment arrives at the next hook', () => {
    const n = manager()
    keepHandedIn(n, report, 1)
    n.queued = [{ from: 'Director', text: 'Check the next shelf.', at: 2 }]
    expect(handIn(n, '/demo/library')?.text).toContain('Check the next shelf.')
    keepAnswer(n, 'The next shelf is checked.', 3)
    expect(n.result?.text).toBe('The next shelf is checked.')
  })
})
