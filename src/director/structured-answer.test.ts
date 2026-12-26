import { expect, it } from 'vitest'
import { claudeFrame } from './claude'
import { output } from './stream'
import type { Chat } from './shared'

it('keeps the completed Claude result for the helper’s parent', () => {
  const helper = {
    id: 'helper',
    name: 'Helper',
    agent: 'claude',
    parent: 'manager',
    messages: [{ from: 'Manager', text: 'Do the work', at: 1 }]
  } as Chat
  claudeFrame(
    { type: 'result', result: 'The work is complete.' },
    (event) => output(helper, event),
    () => {}
  )
  expect(helper.result?.text).toBe('The work is complete.')
  expect(helper.result?.by).toBe('Manager')
})
