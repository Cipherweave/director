// Reload never cuts off working helpers. A program's own sub agents and background tasks live
// inside its process and would die with it, so while any is working Reload waits for them, or
// stops them only when the person says so.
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

/** Those of them still working: a reload now would cut these off. */
export function workingHelpers<T extends Row>(nodes: T[], n: Pick<Chat, 'id'>): T[] {
  return sessionHelpers(nodes, n).filter((x) => x.state === 'Working' && !x.archived && !x.retired)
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
        // Repeated failures are evidence of decline; a compaction alone is normal.
        if (
          n.kept &&
          !n.archived &&
          !n.closing &&
          !n.removed &&
          !n.retired &&
          !n.held &&
          !n.reloadWhenFree &&
          !n.reloading &&
          !n.reloadError &&
          ((n.health?.failed ?? 0) >= 3 || (n.health?.reopened ?? 0) >= 2)
        ) {
          n.reloadWhenFree = true
          update()
        }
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
