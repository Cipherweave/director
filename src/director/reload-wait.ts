// Reload never cuts off working helpers. A program's own sub agents live inside its process and
// would die with it, so while any is working Reload waits for them, or stops them only when somebody
// says so. The same for a build or test through `director orchestration heavy`: it ends, and costs
// time. Any other command may be a watch that never ends: it stops, and the new chat is told.
import type { BoardIndex } from './board-index'
import { isCommand } from './item-state'
import type { Chat, View } from './shared'

type Row = Pick<Chat, 'id' | 'parent' | 'observed' | 'state' | 'archived' | 'retired' | 'helper'>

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

/** What a Reload waits for. */
export function holding<T extends Row>(nodes: T[], n: Pick<Chat, 'id' | 'step'>) {
  return { helpers: workingHelpers(nodes, n).filter((x) => !isCommand(x)), step: n.step }
}
export const holds = ({ helpers, step }: ReturnType<typeof holding>) => !!helpers.length || !!step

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

export const holdingText = ({ helpers, step }: ReturnType<typeof holding>) =>
  helpers.length || !step
    ? `${helpers.length} helper${helpers.length === 1 ? ' is' : 's are'} still working`
    : `${step.name} is still ${step.waiting ? 'waiting for memory' : 'running'}`

export function unsafe(n: Chat) {
  // Terminal counts include idle servers and hooks. Its active jobs are tracked by workingHelpers.
  return (
    (!n.interactive && (n.tasks ?? 0) > 0) ||
    !['Idle', 'Done'].includes(n.state) ||
    (n.interactive && !n.ready) ||
    onTheWay(n)
  )
}
/** Something is on its way in or out, whether it works or rests: closing the chat now would lose it. */
export function onTheWay(n: Chat) {
  return (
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

/** Said in the window until the person's next message is answered (reloadNoticed). */
export function notReloaded(n: Chat, why: string) {
  n.reloadError = `Not reloaded. ${why}${why.includes(SAME) ? '' : ` ${SAME}`}`
  n.reloadFailedAt = Date.now()
  n.choice = undefined
}
/** At the end of a turn: did the person write after the Reload failed? Then they have seen it. */
export function reloadNoticed(n: Chat) {
  const last = n.messages.findLast((m) => !m.tool && !m.note && m.from !== n.name)
  if (n.reloadError && last?.from === 'You' && (last.at ?? 0) > (n.reloadFailedAt ?? 0)) {
    n.reloadError = undefined
    n.reloadFailedAt = undefined
  }
}

const SAME = 'This chat goes on as it was.'
const TIMES = 3
const LONGEST = 600000
const WHY = 'New work, such as a report, came in'
const QUIET = `${SAME} Press Reload when it is quiet.`

/**
 * New work came in while a Reload ran that somebody had pressed. The chat goes on as it was, and the
 * Reload waits until it is quiet and begins again: three times, for ten minutes, then it says so.
 * Helpers that work by then are waited for, also after "stop them": that yes was for the earlier ones.
 */
export function interrupted(n: Chat, began: number) {
  const { times, since } = n.reloadAgain ?? { times: 0, since: began }
  n.reloadWhenFree = undefined
  n.reloadAgain = undefined
  if (times >= TIMES) {
    notReloaded(n, `${WHY} each time, also after it began again ${TIMES} times. ${QUIET}`)
  } else {
    n.reloadAgain = { times: times + 1, since }
    n.reloadWhenFree = true
  }
}

/** What the row and the button say while an interrupted Reload waits. */
export const againText = (n: Pick<Chat, 'reloadAgain' | 'reloadWhenFree'>) =>
  n.reloadAgain && n.reloadWhenFree
    ? `Reload waits: ${WHY.toLowerCase()} while it ran. It begins again when this chat is quiet`
    : undefined

export function reloadGate(
  view: View,
  reload: (n: Chat, stop?: boolean) => void,
  /** True while a reload cannot start anyway (mid turn, a question open, already reloading). */
  busy: (n: Chat) => boolean,
  update: () => void
) {
  return {
    /**
     * 'now' reloads at once and so stops what holds it; 'cancel' drops a pending wait; anything
     * else reloads at once only when nothing holds it, and otherwise waits.
     */
    request(n: Chat, mode = '') {
      if (n.reloading) {
        return { waiting: true, helpers: holding(view.board.nodes, n).helpers.length }
      }
      if (mode === 'cancel') {
        n.reloadWhenFree = undefined
        n.reloadAgain = undefined
        n.choice = undefined
        update()
        return { waiting: false, helpers: holding(view.board.nodes, n).helpers.length }
      }
      const held = holding(view.board.nodes, n)
      const helpers = held.helpers.length
      // Mid turn, or work that nobody chose to stop: it waits, and says so.
      if (unsafe(n) || busy(n) || (holds(held) && mode !== 'now')) {
        n.reloadWhenFree = mode === 'now' ? 'now' : true
        n.reloadError = undefined
        update()
        return { waiting: true, helpers, ...(held.step && { step: held.step.name }) }
      }
      n.reloadWhenFree = undefined
      reload(n, mode === 'now')
      return { waiting: false, helpers }
    },
    /** Called on the app's regular sweep: reload the sessions that nothing holds any more. */
    tick() {
      for (const n of view.board.nodes) {
        if (!n.reloadWhenFree) {
          continue
        }
        if (n.archived || n.closing || n.removed) {
          n.reloadWhenFree = undefined
          n.reloadAgain = undefined
          continue
        }
        if (n.reloadAgain && Date.now() - n.reloadAgain.since > LONGEST) {
          n.reloadWhenFree = undefined
          n.reloadAgain = undefined
          notReloaded(n, `${WHY}, and for ten minutes this chat was not quiet. ${QUIET}`)
          update()
          continue
        }
        // 'now' was the person's choice to stop the helpers: only the turn itself is waited for.
        if (
          (n.reloadWhenFree !== 'now' && holds(holding(view.board.nodes, n))) ||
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
          n.reloadAgain = undefined
          notReloaded(n, err instanceof Error ? err.message : 'It could not start.')
        }
        update()
      }
    }
  }
}
