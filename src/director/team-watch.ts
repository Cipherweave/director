// Every ten seconds, for all open projects together: what runs and what it uses. It never stops
// an agent, wakes none and decides nothing about the work itself.
import { teamOf } from './preferences'
import { heavySteps } from '../main/memory/heavy-steps'
import { keepMemory } from '../shared/agent-map/resources'
import { measure, rooms } from './usage'
import { dropCopy } from './worker-close'
import type { sessions } from './sessions'
import type { View } from './shared'

type Entry = { view: View; host: ReturnType<typeof sessions> }
export const LOOK = 10000
/** Finished copies of earlier versions: first this long after the start, then once in this time. */
export const TIDY = 30 * 60_000

export function teamWatch(entries: () => Entry[]) {
  let next = 0
  let busy = false
  let tidyAt = Date.now() + TIDY
  let tidying: Promise<void> | undefined
  /** One copy a round, the next one each time: a look at one that stays reads its whole history. */
  async function tidy(list: Entry[], now: number) {
    const left = list
      .flatMap((e) => e.view.board.nodes)
      .filter((n) => n.archived && n.task?.copy && !n.task.copy.joined)
    if (left.length) {
      await dropCopy(left[Math.floor(now / TIDY) % left.length]).catch(() => undefined)
    }
  }
  /** Builds and tests take turns in one list, and agents that come back need the disk themselves. */
  const calm = (list: Entry[], now: number) =>
    !heavySteps(now).length && !list.some((e) => e.view.board.nodes.some((n) => n.coming))

  async function look(now: number) {
    const list = [...entries()]
    const settings = list[0]?.view.settings
    const team = teamOf(settings)
    rooms.rules = { keep: team.keep, most: team.mode === 'off' ? undefined : team.atMost }
    keepMemory(settings?.memoryFree)
    if (!list.some((e) => e.host.clients.size)) {
      return
    }
    if (!tidying && now >= tidyAt && calm(list, now)) {
      tidyAt = now + TIDY
      tidying = tidy(list, now).finally(() => (tidying = undefined))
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
