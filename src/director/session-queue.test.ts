// What waits for an agent never goes in beside its work: the hooks only look.
import { expect, it } from 'vitest'
import { signal } from './program-events'
import { enqueue } from './queue'
import { sessionHooks } from './session-hooks'
import type { Chat } from './shared'

it.each(['claude', 'codex'] as const)(
  '%s: no step takes or answers a waiting message',
  async (agent) => {
    const conversation = '12345678-1234-1234-1234-123456789012'
    const node = { id: 'n', name: 'Garden', agent, conversation, messages: [] } as unknown as Chat
    const off = sessionHooks(
      agent,
      node,
      '/tmp',
      () => undefined,
      () => conversation,
      () => undefined
    )
    try {
      enqueue(node, 'Use the blue pot', 'You')
      const queued = structuredClone(node.queued)
      for (const hook_event_name of [
        'SessionStart',
        'UserPromptSubmit',
        'PreToolUse',
        'PostToolUse',
        'PostToolUseFailure',
        'Stop'
      ]) {
        const event = { session_id: conversation, hook_event_name, source: 'compact', prompt: 'x' }
        expect(signal(agent, JSON.stringify(event))).toBeUndefined()
        await new Promise((done) => setImmediate(done))
      }
      expect([node.queued, node.messages]).toEqual([queued, []])
    } finally {
      off()
    }
  }
)
