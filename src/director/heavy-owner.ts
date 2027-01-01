// Which agent a heavy step belongs to. The step carries the fingerprint of the word its chat gave
// to its commands; the agent keeps the fingerprints of its own chats. Nothing is read here.
import { createHash } from 'node:crypto'
import { ownedSteps } from '../main/memory/heavy-steps'
import { keeperList } from '../main/memory/keeper-reader'
import type { Chat } from './shared'

/** The same as `owner` in heavy_owner.go. */
export const callerMark = (token?: string) =>
  token ? [createHash('sha256').update(token).digest('hex').slice(0, 24)] : []

/** Puts on every agent the step of its own that goes on. True when something changed. */
export function showSteps(nodes: Chat[], _now: number, list = keeperList()) {
  const steps = ownedSteps(list)
  let changed = false
  for (const n of nodes) {
    const mine = n.callers && !n.archived ? steps.filter((s) => n.callers!.includes(s.owner)) : []
    const runs = mine.filter((s) => !s.waiting)
    const names = [...new Set((runs.length ? runs : mine).map((s) => s.name))].join(', ')
    const since = runs.length ? undefined : mine.find((s) => s.since)?.since
    const wait = runs.length ? undefined : mine.find((s) => s.wait)?.wait
    const step = mine.length
      ? { name: names, waiting: !runs.length, ...(since && { since }), ...(wait && { wait }) }
      : undefined
    if (
      n.step?.name !== step?.name ||
      n.step?.waiting !== step?.waiting ||
      n.step?.since !== step?.since ||
      n.step?.wait !== step?.wait
    ) {
      n.step = step
      changed = true
    }
  }
  return changed
}
