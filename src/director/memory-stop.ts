// When memory is nearly used up. The small program that watches every start ends a build then
// (config/agent-map/host/keeper). A chat only the app can choose: it knows who leads others, who
// rests and what is on its way. It closes one helper for a moment, never the Director or a manager,
// and opens it again at once with its session: the new start waits for room like every start.
import { keeperList } from '../main/memory/keeper-reader'
import type { KeeperList, KeeperSide } from '../shared/agent-map/keeper'
import { sideOf } from './capacity'
import { checklistManager } from './checklist-messages'
import { fact } from './fact-line'
import { onTheWay, unsafe, workingHelpers } from './reload-wait'
import { windows } from './runtime'
import { wake } from './resume'
import { audit } from './signals'
import type { sessions } from './sessions'
import type { Chat, View } from './shared'
import { mayClose } from './task'

const MB = 2 ** 20
/** As the small program: less than this at two readings that lie half a second apart. */
const LOW = 350 * MB
const APART = 500
/** What the last one held comes back first, before another is chosen. */
const SETTLES = 5000
/** Two readings further apart than this do not show one shortage. */
const TOGETHER = 5000
/**
 * After a step its result stands in the chat's file, and nothing new is said yet. The row of a
 * command goes up to two seconds after its step: so long the app looks again.
 */
const WRITTEN = 400
const AGAIN = 500
const LOOKS = 5
/** As long as this nobody could be closed: the log says so. */
const NOBODY = 10_000

type Host = Pick<ReturnType<typeof sessions>, 'close' | 'launch' | 'deliver' | 'promptFree'>
type Tab = { view: View; host: Host }
type Limit = keyof KeeperList['free']

const place = (limit: Limit) => (limit === 'memory' ? 'here' : 'in Windows')
const applies = (side: KeeperSide | undefined, limit: Limit) =>
  !side || (limit === 'memory' ? side !== 'windows' : side !== 'unix')

/** Only a helper that leads nobody and keeps no section, with a chat to come back to. */
function helper(view: View, n: Chat) {
  return (
    !!n.parent &&
    !n.observed &&
    !n.helper &&
    !checklistManager(n) &&
    !!n.conversation &&
    !view.board.areas.some((a) => a.manager === n.id) &&
    // One that has handed in its work goes for good, by the regular look (task.ts).
    !mayClose(view, n, Date.now()) &&
    !n.coming &&
    !n.reloading &&
    !n.reloadWhenFree &&
    !n.deferred &&
    !view.board.nodes.some(
      (c) => c.parent === n.id && !c.observed && !c.archived && !c.removed && !c.retired
    )
  )
}

/** At this moment nothing would be lost: no step, no command of its own, no message on its way. */
const free = (view: View, n: Chat) =>
  !onTheWay(n) &&
  !n.queued?.length &&
  !n.draftPending &&
  !n.step &&
  !workingHelpers(view.board.nodes, n).length

export function memoryStop(
  tabs: () => Tab[],
  update: () => void,
  list: () => KeeperList | undefined = keeperList,
  write: (line: string) => void = audit
) {
  /** For each limit that is short: since when, and the newest reading that said so. */
  const low = new Map<Limit, { first: number; last: number }>()
  let settled = 0
  let said = false
  /** Nobody rests: the next helper that ends a step is closed. */
  let next = false

  /** What is short now at two readings, the shortest first. Every limit counts for itself. */
  function shortest() {
    const now = list()
    for (const limit of ['windows memory', 'windows promise', 'memory'] as const) {
      const free = now?.free[limit]
      const before = low.get(limit)
      if (!now || free === undefined || free >= LOW) {
        low.delete(limit)
      } else if (!before || now.at < before.last || now.at - before.last > TOGETHER) {
        low.set(limit, { first: now.at, last: now.at })
      } else {
        before.last = now.at
      }
    }
    const [limit, since] =
      [...low]
        .filter(([, { first, last }]) => last - first >= APART)
        .sort(([a], [b]) => now!.free[a]! - now!.free[b]!)[0] ?? []
    return limit && { list: now!, limit, since: since!, free: Math.round(now!.free[limit]! / MB) }
  }
  type Short = NonNullable<ReturnType<typeof shortest>>
  /** A build goes first, by its own small program; and what just ends gives its memory back. */
  const others = ({ list, limit }: Short) =>
    Date.now() < settled ||
    list.rows.some(
      (r) =>
        r.alive &&
        applies(r.side, limit) &&
        (r.state === 'stopping' ||
          (r.kind === 'build' && (r.state === 'running' || r.state === 'starting')))
    )
  const candidates = (short: Short) =>
    tabs().flatMap(({ view, host }) => {
      const side = (n: Chat) =>
        sideOf((n.folder || view.folder)?.startsWith('/') && windows, windows)
      return view.board.nodes
        .filter((n) => helper(view, n) && applies(side(n), short.limit))
        .map((n) => ({ view, host, n }))
    })

  function close({ view, host, n }: Tab & { n: Chat }, { limit, free }: Short) {
    const working = n.state === 'Working'
    const manager = view.board.nodes.find((x) => x.id === n.parent)
    write(
      `memory: ${free} MB free ${place(limit)}, one helper ${working ? 'between two steps' : 'at rest'} was closed and opens again when there is room`
    )
    low.clear()
    next = false
    settled = Date.now() + SETTLES
    host.close(n)
    n.state = 'Paused'
    // Claude goes on with its turn by itself; Codex has no switch for that and is told.
    const opens = wake([n], host, update, working && n.agent === 'claude') > 0
    if (working && n.agent === 'codex') {
      fact(
        n,
        'From Director, the app, not from a person: The computer had almost no free memory, so this chat was closed for a moment in the middle of its work. You can go on where you stopped.'
      )
    }
    if (manager) {
      fact(
        manager,
        `From Director, the app, not from a person: The computer had only ${free} MB of free memory, so your helper "${n.name}" was closed for a moment. Its chat is saved${opens ? ', and it goes on by itself as soon as there is room.' : `. It could not be opened again: ${n.line}`}`
      )
      host.deliver(manager)
    }
    update()
  }

  return {
    /** Once a second, with the newest reading of the small program. */
    look() {
      const short = shortest()
      if (!low.size) {
        said = next = false
      }
      if (!short) {
        return
      }
      const all = others(short) ? undefined : candidates(short)
      const rests = all
        ?.filter(({ view, host, n }) => free(view, n) && !unsafe(n) && host.promptFree(n))
        .sort((a, b) => (a.n.end ?? 0) - (b.n.end ?? 0))[0]
      if (rests) {
        close(rests, short)
        return
      }
      next = !!all?.some(({ n }) => n.state === 'Working')
      if (!said && ((all && !next) || short.since.last - short.since.first >= NOBODY)) {
        said = true
        write(
          `memory: ${short.free} MB free ${place(short.limit)}, no helper can be closed without a loss: nothing was stopped`
        )
      }
    },
    /** A step of this chat ended. */
    step(n: Chat) {
      if (!next) {
        return
      }
      const look = (after: number, left: number) =>
        setTimeout(() => {
          const short = next && shortest()
          const one =
            short &&
            !others(short) &&
            candidates(short).find((x) => x.n === n && n.state === 'Working')
          if (!one || onTheWay(n)) {
            return
          }
          if (free(one.view, n)) {
            close(one, short)
          } else if (left > 1) {
            look(AGAIN, left - 1)
          }
        }, after).unref()
      look(WRITTEN, LOOKS)
    }
  }
}
