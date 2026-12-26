// How a helper starts: the computer has room. Without room it waits, and the app starts it then.
// All of it stands on the row itself, so a restart of the app forgets nothing.
import { checkStart, CapacityError, releaseSlot } from './capacity'
import { teamOf } from './preferences'
import { untagged } from './quoted'
import { add, type Chat, type View } from './shared'

/** Every open project: one computer and one set of files for all of them. */
export const open = new Set<View>()

const EVERY = 3000
const live = (n: Chat) => !n.archived && !n.retired && !n.removed && !n.closing && !n.held
export const waiting = (view: View) =>
  view.board.nodes
    .filter((n) => n.task?.waits && live(n))
    .toSorted((a, b) => a.task!.waits!.since - b.task!.waits!.since)

/** Not started yet: words for it go in with its task. */
export function toTask(n: Chat, text: string, from: string) {
  if (!n.task?.waits || !n.task.wish) {
    return false
  }
  n.task.wish.spec += `\n\n${from === 'You' ? text : untagged(text)}`
  add(n, text, from)
  return true
}

type Entry = { manual: boolean; force?: boolean }
type Data = Awaited<ReturnType<typeof checkStart>>
export type Entered = { data?: Data }

/** Gets room for a start, or marks that it waits for it and gives nothing. */
export async function enter(
  view: View,
  n: Chat,
  { manual, force }: Entry
): Promise<Entered | undefined> {
  const wish = n.task?.wish
  const { mode } = teamOf(view.settings)
  const since = n.task?.waits?.since
  const queue = [...open].flatMap(waiting).filter((x) => x.task!.waits!.for === 'room' && x !== n)
  let data: Data
  try {
    // Who came first starts first, when both need the same plan.
    if (!manual && since === undefined && queue.some((x) => x.agent === n.agent)) {
      throw new CapacityError('An earlier request for this plan is waiting.')
    }
    data = await checkStart(
      force,
      manual,
      {
        id: n.id,
        agent: n.agent,
        model: n.model,
        project: view.folder,
        folder: n.folder || view.folder,
        side: view.wsl ? 'ubuntu' : undefined
      },
      view.settings
    )
  } catch (e) {
    if (!(e instanceof CapacityError) || manual || !wish || mode !== 'automatic') {
      throw e
    }
    const before = queue.filter((x) => x.task!.waits!.since < (since ?? Infinity)).length
    n.task!.waits = { for: 'room', since: since ?? Date.now() }
    n.line = `Waiting for room, ${before + 1} of ${queue.length + 1}. ${e.message}`.trim()
    return
  }
  if (!live(n)) {
    releaseSlot(data?.slot)
    return
  }
  if (n.task && live(n)) {
    n.task.waits = undefined
  }
  return { data }
}

/** A start that came to nothing gives everything back. */
export function leave(n: Chat, got?: Entered) {
  releaseSlot(got?.data?.slot)
  n.archived = true
}

type Queue = {
  start: (n: Chat, got: Entered) => void
  failed: (n: Chat, why: string) => void
  update: () => void
}

const queues = new WeakMap<View, Queue>()
let busy = false
let seen = 0

export function startQueue(view: View, act: Omit<Queue, 'update'>, update: () => void) {
  queues.set(view, { ...act, update })
  return tick
}

// Every tab can tick in the same sweep. Only one may spend the next place.
async function tick(now: number) {
  if (busy || (now >= seen && now - seen < EVERY)) {
    return
  }
  const pending = [...open].flatMap((view) => waiting(view).map((n) => ({ view, n })))
  if (!pending.length) {
    return
  }
  busy = true
  seen = now
  try {
    pending.sort((a, b) => a.n.task!.waits!.since - b.n.task!.waits!.since)
    for (const { view, n } of pending) {
      const act = queues.get(view)
      if (!act || !open.has(view) || !live(n) || !n.task?.waits) {
        continue
      }
      const line = n.line
      const wait = n.task.waits
      let got: Entered | undefined
      try {
        got = await enter(view, n, { manual: false })
        if (got) {
          if (!open.has(view) || !live(n)) {
            releaseSlot(got.data?.slot)
            n.task.waits = wait
          } else {
            act.start(n, got)
          }
          act.update()
          return
        }
      } catch (e) {
        releaseSlot(got?.data?.slot)
        n.task.waits = undefined
        act.failed(n, e instanceof Error ? e.message : 'It could not start.')
      }
      if (line !== n.line) {
        act.update()
      }
    }
  } finally {
    busy = false
  }
}
