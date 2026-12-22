import { randomUUID } from 'node:crypto'
import { checkStart, releaseSlot, sideOf } from './capacity'
import { AGENT_TOOLS } from './observed'
import type { Hook } from './program-events'
import type { Chat, View } from './shared'
import { windows } from './runtime'
import { dropCall } from './edits'

type Place = { slot?: number; type: string; child?: string }

/** Native children count in the helper budget, though they have no process reading of their own. */
export function subagentRoom(node: Chat, folder: string, settings: () => View['settings']) {
  const places = new Map<string, Place>()
  let closed = false
  const drop = (key: string) => {
    releaseSlot(places.get(key)?.slot)
    places.delete(key)
  }
  const deny = (f: Hook, reason: string) => {
    dropCall(node, f)
    return { deny: `No room: ${reason}` }
  }
  return {
    duplicate(f: Hook) {
      return f.hook_event_name === 'PreToolUse' && AGENT_TOOLS.has(f.tool_name ?? '')
        ? deny(f, 'this sub-agent start was already handled.')
        : undefined
    },
    async hook(f: Hook): Promise<{ deny: string } | undefined> {
      const name = f.hook_event_name
      const key = `${f.session_id}:${f.tool_use_id}`
      if (name === 'SubagentStart' && f.agent_id) {
        const place = [...places.values()].find(
          (p) => !p.child && (!f.agent_type || p.type === f.agent_type)
        )
        if (place) {
          place.child = f.agent_id
        }
      } else if (name === 'SubagentStop' && f.agent_id) {
        for (const [id, p] of places) {
          if (p.child === f.agent_id) {
            drop(id)
          }
        }
      } else if (name === 'PostToolUseFailure') {
        if (!places.get(key)?.child) {
          drop(key)
        }
      }
      if (name !== 'PreToolUse' || !AGENT_TOOLS.has(f.tool_name ?? '')) {
        return
      }
      if (closed) {
        return deny(f, 'this program has ended.')
      }
      if (!f.tool_use_id) {
        return deny(f, 'the sub-agent start has no call identity.')
      }
      if (places.has(key)) {
        return deny(f, 'this sub-agent start was already handled.')
      }
      try {
        const input = f.tool_input ?? {}
        const sample = await checkStart(
          false,
          false,
          {
            id: `native:${randomUUID()}`,
            agent: node.agent,
            model:
              typeof input.model === 'string' && input.model !== 'inherit'
                ? input.model
                : node.model,
            project: folder,
            side: sideOf(windows && folder.startsWith('/'))
          },
          settings()
        )
        if (closed) {
          releaseSlot(sample?.slot)
          return deny(f, 'this program has ended.')
        }
        places.set(key, {
          slot: sample?.slot,
          type: String(input.subagent_type ?? input.agent_type ?? 'general-purpose')
        })
        // Room taken: nothing is answered, so the program's own permission question stays.
      } catch {
        // No room, or no answer about it: the map shows the computer, and the program still starts
        // its own helper as it would.
      }
    },
    close() {
      closed = true
      for (const key of places.keys()) {
        drop(key)
      }
    }
  }
}
