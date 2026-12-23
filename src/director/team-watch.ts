// Every ten seconds, for all open projects together: what runs and what it uses. It never stops
// an agent, wakes none and decides nothing about the work itself.
import { teamOf } from './preferences'
import { keepMemory } from '../shared/agent-map/resources'
import { measure, rooms } from './usage'
import { dropCopy } from './worker-close'
import type { sessions } from './sessions'
import type { View } from './shared'

type Entry = { view: View; host: ReturnType<typeof sessions> }
export const LOOK = 10000

export function teamWatch(entries: () => Entry[]) {
  let next = 0
  let busy = false
  let swept = 0
  let tidying: Promise<void> | undefined
  async function tidy(list: Entry[]) {
    for (const { view } of list) {
      for (const n of view.board.nodes.filter((x) => x.archived && x.task?.copy)) {
        await dropCopy(view, n, undefined, 0).catch(() => undefined)
      }
    }
  }

  async function look(now: number) {
    const list = [...entries()]
    const settings = list[0]?.view.settings
    const team = teamOf(settings)
    rooms.rules = { keep: team.keep, most: team.mode === 'off' ? undefined : team.atMost }
    keepMemory(settings?.memoryFree)
    if (!list.some((e) => e.host.clients.size)) {
      return
    }
    // One at a time, and seldom: each look at a copy that stays reads much and fills the cache.
    if (!tidying && now - swept > 600000) {
      swept = now
      tidying = tidy(list).finally(() => (tidying = undefined))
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
      await look(now)
    } finally {
      busy = false
    }
  }
}
