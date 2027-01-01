// Every ten seconds, for all open projects together: what runs and what it uses. It never stops
// an agent, wakes none, removes no work and decides nothing.
import { measure, quotaPreference } from './usage'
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
    quotaPreference(settings)
    if (!list.some((e) => e.host.clients.size)) {
      return
    }
    const { agents } = await measure()
    const byId = new Map(
      agents.filter((agent) => agent.id && agent.measured).map((agent) => [agent.id, agent])
    )
    for (const n of list.flatMap((e) => e.view.board.nodes)) {
      const reading = byId.get(n.id)
      n.run = reading && { memory: reading.memory }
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
