import { randomUUID } from 'node:crypto'
import { checkStart, releaseSlot, sideOf } from './capacity'
import { AGENT_TOOLS } from './observed'
import type { Hook } from './program-events'
import type { Chat, View } from './shared'
import { windows } from './runtime'

type Place = { slot?: number; type: string; child?: string }

/** An agent's own sub-agents are counted, never refused: the program starts them as it would. */
export function subagentRoom(node: Chat, folder: string, settings: () => View['settings']) {
  const places = new Map<string, Place>()
  let closed = false
  const drop = (key: string) => {
    releaseSlot(places.get(key)?.slot)
    places.delete(key)
  }
  return {
    async hook(f: Hook): Promise<void> {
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
      if (closed || !f.tool_use_id || places.has(key)) {
        return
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
        if (closed || places.has(key)) {
          releaseSlot(sample?.slot)
          return
        }
        places.set(key, {
          slot: sample?.slot,
          type: String(input.subagent_type ?? input.agent_type ?? 'general-purpose')
        })
      } catch {
        // No reading: it is not counted.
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
