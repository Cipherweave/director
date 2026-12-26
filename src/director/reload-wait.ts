// Reload never cuts off working helpers. A program's own sub agents and background tasks live
// inside its process and would die with it, so while any is working Reload waits for them, or
// stops them only when the person says so.
import type { BoardIndex } from './board-index'
import type { Chat, View } from './shared'

type Row = Pick<Chat, 'id' | 'parent' | 'observed' | 'state' | 'archived' | 'retired'>

/** Everything that lives inside this session's own process: its sub agents, theirs, its tasks. */
export function sessionHelpers<T extends Row>(nodes: T[], n: Pick<Chat, 'id'>): T[] {
  const inside = new Set([n.id])
  const found: T[] = []
  // Parents come before their children on the board, so one pass reaches every depth.
  for (const x of nodes) {
    if (x.parent && inside.has(x.parent) && x.observed) {
      inside.add(x.id)
      found.push(x)
    }
  }
  return found
}

/**
 * All of them that are still open anywhere, and whom they live under, in the order of the board.
 * sessionHelpers finds the same open ones in this list: on a long used board nearly all are closed.
 */
export function openHelpers<T extends Row>(nodes: T[]): T[] {
  const above = new Set<string>()
  const found: T[] = []
  for (let i = nodes.length - 1; i >= 0; i--) {
    const x = nodes[i]
    if (x.observed && (!x.archived || above.has(x.id))) {
      found.push(x)
      if (x.parent) {
        above.add(x.parent)
      }
    }
  }
  return found.toReversed()
}

/** Those of them still working: a reload now would cut these off. */
export function workingHelpers<T extends Row>(nodes: T[], n: Pick<Chat, 'id'>): T[] {
  return sessionHelpers(nodes, n).filter((x) => x.state === 'Working' && !x.archived && !x.retired)
}

// A read batch has its own index object, so nothing here outlives the batch.
const batches = new WeakMap<BoardIndex, Map<string, Chat[]>>()

/**
 * workingHelpers over the index's observed agents, worked out for every agent in one pass:
 * asking it agent by agent searched the whole list again each time and froze the app.
 */
export function batchWorkingHelpers(index: BoardIndex, n: Pick<Chat, 'id'>): Chat[] {
  let working = batches.get(index)
  if (!working) {
    batches.set(index, (working = new Map()))
    // Only what is at work and whom it lives under can matter: on a long used board that is a handful
    // of tens of thousands. An id that stands there twice, in a damaged record, leads up two ways.
    const near = new Set<string>()
    const first = index.twice.map((x) => index.byId.get(x.id)!)
    for (const x of [...index.helping, ...index.twice, ...first]) {
      near.add(x.id)
      for (let up = index.byId.get(x.parent ?? ''); up && !near.has(up.id);) {
        near.add(up.id)
        up = index.byId.get(up.parent ?? '')
      }
    }
    // For each agent, the agents it lives inside so far: sessionHelpers' `inside`, turned round.
    const insideOf = new Map<string, Set<string>>()
    for (const x of index.observed) {
      if (!x.parent || !near.has(x.id)) {
        continue
      }
      const above = new Set(insideOf.get(x.parent)).add(x.parent)
      const known = insideOf.get(x.id) ?? new Set<string>()
      for (const id of above) {
        known.add(id)
        if (x.state === 'Working' && !x.archived && !x.retired) {
          const list = working.get(id)
          if (list) {
            list.push(x)
          } else {
            working.set(id, [x])
          }
        }
      }
      insideOf.set(x.id, known)
    }
  }
  return working.get(n.id) ?? []
}

export const helpersText = (count: number) =>
  `${count} helper${count === 1 ? ' is' : 's are'} still working`

export function unsafe(n: Chat) {
  return (
    // Terminal counts include idle servers and hooks. Its active jobs are tracked by workingHelpers.
    (!n.interactive && (n.tasks ?? 0) > 0) ||
    !['Idle', 'Done'].includes(n.state) ||
    (n.interactive && !n.ready) ||
    n.pending ||
    n.question ||
    n.first ||
    n.outgoing ||
    n.held ||
    n.writing ||
    n.closing ||
    n.archived ||
    n.removed ||
    n.retired ||
    n.messages.some((m) => m.partial || m.result === 'running') ||
    (n.typedAt && Date.now() - n.typedAt < 15000)
  )
}

export function reloadGate(
  view: View,
  reload: (n: Chat, stop?: boolean) => void,
  /** True while a reload cannot start anyway (mid turn, a question open, already reloading). */
  busy: (n: Chat) => boolean,
  update: () => void
) {
  return {
    /**
     * 'now' reloads at once and so stops the helpers; 'cancel' drops a pending wait; anything
     * else reloads at once only when no helper is working, and otherwise waits for them.
     */
    request(n: Chat, mode = '') {
      if (n.reloading) {
        return { waiting: true, helpers: workingHelpers(view.board.nodes, n).length }
      }
      // The person asked: earlier cancelled tries no longer count.
      n.reloadTries = undefined
      if (mode === 'cancel') {
        n.reloadWhenFree = undefined
        update()
        return { waiting: false, helpers: workingHelpers(view.board.nodes, n).length }
      }
      const helpers = workingHelpers(view.board.nodes, n).length
      // Mid turn, or helpers at work that the person did not choose to stop: it waits, and says so.
      if (unsafe(n) || busy(n) || (helpers && mode !== 'now')) {
        n.reloadWhenFree = mode === 'now' ? 'now' : true
        n.reloadError = undefined
        update()
        return { waiting: true, helpers }
      }
      n.reloadWhenFree = undefined
      reload(n, mode === 'now')
      return { waiting: false, helpers }
    },
    /** Called on the app's regular sweep: reload the sessions whose helpers have all finished. */
    tick() {
      for (const n of view.board.nodes) {
        if (!n.reloadWhenFree) {
          continue
        }
        if (n.archived || n.closing || n.removed) {
          n.reloadWhenFree = undefined
          continue
        }
        // 'now' was the person's choice to stop the helpers: only the turn itself is waited for.
        if (
          (n.reloadWhenFree !== 'now' && workingHelpers(view.board.nodes, n).length) ||
          unsafe(n) ||
          busy(n)
        ) {
          continue
        }
        const stop = n.reloadWhenFree === 'now'
        n.reloadWhenFree = undefined
        try {
          reload(n, stop)
        } catch (err) {
          n.reloadError = `Reload did not start. ${err instanceof Error ? err.message : ''}`.trim()
        }
        update()
      }
    }
  }
}
