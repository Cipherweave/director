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
      expect(answer?.hookSpecificOutput.additionalContext).toContain('Use the blue pot')
      expect(answer?.hookSpecificOutput.additionalContext).toContain('Check the soil first')
      expect(node.queued).toBeUndefined()
      expect(node.messages.map((m) => [m.from, m.text])).toEqual([
        ['You', 'Use the blue pot'],
        ['Director', 'Check the soil first']
      ])
      enqueue(node, 'Keep the old pot', 'You')
      expect(await hook('PostToolUseFailure', { event_id: 'first' })).toBeUndefined()
      expect(node.queued?.map((q) => q.text)).toEqual(['Keep the old pot'])
      expect(
        (await hook('PostToolUse', { event_id: 'next' }))?.hookSpecificOutput.additionalContext
      ).toContain('Keep the old pot')
      expect(node.queued).toBeUndefined()
      await hook('Stop')
      expect(node.messages).toHaveLength(3)
    } finally {
      off?.()
    }
  }
)
