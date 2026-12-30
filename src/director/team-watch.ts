// Every ten seconds, for all open projects together: what runs and what it uses. It never stops
// an agent, wakes none, removes no work and decides nothing.
import { teamOf } from './preferences'
import { keepMemory } from '../shared/agent-map/resources'
import { measure, rooms } from './usage'
import type { sessions } from './sessions'
import type { View } from './shared'

type Entry = { view: View; host: ReturnType<typeof sessions> }
export const LOOK = 10000

export function teamWatch(entries: () => Entry[]) {
  let next = 0
  let busy = false
  async function look() {
    const list = [...entries()]
    const settings = list[0]?.view.settings
    rooms.rules = { keep: teamOf(settings).keep }
    keepMemory(settings?.memoryFree)
    if (!list.some((e) => e.host.clients.size)) {
      return
    }
    await measure()
    for (const n of list.flatMap((e) => e.view.board.nodes)) {
      n.run = rooms.runs.get(n.id)
    }
  }

  return async (now = Date.now()) => {
    if (busy || now < next) {
      return
    }
    busy = true
    next = now + LOOK
    try {
      await look()
    } finally {
      busy = false
    }
  }
}
