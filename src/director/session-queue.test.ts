import { outputOf } from './hook-answer-fixture'
import { expect, it } from 'vitest'
import { signal } from './program-events'
import { enqueue } from './queue'
import { sessionHooks } from './session-hooks'
import type { Chat } from './shared'

it.each(['claude', 'codex'] as const)(
  '%s stream session moves queued messages once at its own next step',
  async (agent) => {
    const conversation = '12345678-1234-1234-1234-123456789012'
    const node = { id: 'n', name: 'Garden', agent, conversation, messages: [] } as unknown as Chat
    const off = sessionHooks(
      agent,
      node,
      { start: () => undefined, step: () => undefined },
      () => conversation,
      { folder: '/tmp', changed: () => {} }
    )
    const hook = (event: string, extra: object = {}) =>
      signal(agent, JSON.stringify({ session_id: conversation, hook_event_name: event, ...extra }))
    try {
      enqueue(node, 'Use the blue pot', 'You')
      enqueue(node, 'Check the soil first', 'Director')
      const queued = structuredClone(node.queued)
      await hook('PreToolUse')
      await hook('PostToolUse', { agent_id: 'child' })
      await hook('PostToolUse', { session_id: 'abcdefab-1234-1234-1234-123456789012' })
      expect([node.queued, node.messages]).toEqual([queued, []])
      const answer = await hook('PostToolUseFailure', { event_id: 'first' })
      expect(outputOf(answer)?.additionalContext).toContain('Use the blue pot')
      expect(outputOf(answer)?.additionalContext).toContain('Check the soil first')
      expect(node.queued).toBeUndefined()
      expect(node.messages.map((m) => [m.from, m.text])).toEqual([
        ['You', 'Use the blue pot'],
        ['Director', 'Check the soil first']
      ])
      enqueue(node, 'Keep the old pot', 'You')
      expect(await hook('PostToolUseFailure', { event_id: 'first' })).toBeUndefined()
      expect(node.queued?.map((q) => q.text)).toEqual(['Keep the old pot'])
      expect(
        outputOf(await hook('PostToolUse', { event_id: 'next' }))?.additionalContext
      ).toContain('Keep the old pot')
      expect(node.queued).toBeUndefined()
      await hook('Stop')
      expect(node.messages).toHaveLength(3)
    } finally {
      off?.()
    }
  }
)

it.each([
  ['startup', undefined],
  ['resume', undefined],
  ['compact', 'Start helpers']
])(
  'a stream session that starts by %s hears its guide only when its own chat lost it',
  async (source, guide) => {
    const conversation = '12345678-1234-1234-1234-123456789012'
    const node = { id: 'n', name: 'Garden', agent: 'claude', messages: [] } as unknown as Chat
    const off = sessionHooks(
      'guide',
      node,
      { start: () => undefined, step: () => undefined },
      () => conversation,
      { folder: '/tmp', changed: () => {}, role: 'Start helpers' }
    )
    try {
      const answer = await signal(
        'guide',
        JSON.stringify({ session_id: conversation, hook_event_name: 'SessionStart', source })
      )
      expect(outputOf(answer)?.additionalContext).toBe(guide)
    } finally {
      off?.()
    }
  }
)
