import type { Chat } from './shared'
import type { Event } from './frame'

export type Health = {
  compactions?: number
  failed?: number
  reopened?: number
  cursor?: { session: string; bytes: number }
}

// Only complete shell inputs count. Never put command text in a note or save it with the counts.
const attempts = new WeakMap<
  Chat,
  { pending: Map<string, string>; failures: Map<string, number> }
>()
export function clearAttempts(n: Chat) {
  attempts.delete(n)
}
export function observeHealth(n: Chat, e: Event) {
  if (e.cleared) {
    attempts.delete(n)
    n.health = n.context = n.swapped = undefined
  }
  if (e.compacted) {
    n.context = undefined
  }
  const f = e.native
  if (
    (n.agent === 'claude' &&
      f?.type === 'system' &&
      f.subtype === 'compact_boundary' &&
      !f.parent_tool_use_id) ||
    (n.agent === 'codex' &&
      f?.method === 'item/completed' &&
      f.params?.item?.type === 'contextCompaction')
  ) {
    n.health = { ...n.health, compactions: (n.health?.compactions ?? 0) + 1 }
    n.context = undefined
  }
  if (e.stepCommand && e.toolId && e.stepCommand.length < 2000) {
    const state = attempts.get(n) ?? {
      pending: new Map<string, string>(),
      failures: new Map<string, number>()
    }
    attempts.set(n, state)
    if (state.pending.size < 128) {
      state.pending.set(e.toolId, e.stepCommand)
    }
  }
  const state = attempts.get(n)
  if (!state) {
    return
  }
  if (e.done || e.failure) {
    state.pending.clear()
  }
  if (!e.finished) {
    return
  }
  const cmd = state.pending.get(e.finished)
  state.pending.delete(e.finished)
  if (!cmd || !e.failed) {
    return
  }
  const times = (state.failures.get(cmd) ?? 0) + 1
  if (times > 1) {
    n.health = { ...n.health, failed: Math.max(n.health?.failed ?? 0, times) }
  }
  state.failures.set(cmd, times)
  if (state.failures.size > 64) {
    state.failures.delete(state.failures.keys().next().value!)
  }
}

export function healthLine(n: Chat) {
  const { compactions, failed, reopened } = n.health ?? {}
  return [
    n.context != null &&
      Number.isFinite(n.context) &&
      n.context >= 0 &&
      n.context <= 100 &&
      `context ${Math.round(n.context)}%`,
    compactions && `${compactions} compaction${compactions === 1 ? '' : 's'}`,
    failed && `same command failed ${failed} times`,
    reopened && `work reopened ${reopened} time${reopened === 1 ? '' : 's'}`
  ]
    .filter(Boolean)
    .join(', ')
}
