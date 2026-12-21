// How a helper starts: the files it will change are free, it gets its own copy of a git project,
// and the computer has room. What is missing it waits for, and the app starts it then. All of it
// stands on the row itself, so a restart of the app forgets nothing.
import { join } from 'node:path'
import { locateAsync, readListAsync } from './claims-async'
import { checkStart, CapacityError, releaseSlot } from './capacity'
import { alsoText, begin, intoCopy, plan, waitText } from './claims'
import { makeCopy, project, removeCopy, type Project } from './copies'
import { teamOf } from './preferences'
import { reserveCopy } from './start-disk'
import { APART } from './room'
import { guestHome, terminalHome, windows } from './runtime'
import { ubuntuShare } from './ubuntu'
import { add, type Chat, type View } from './shared'

/** Every open project: one computer and one set of files for all of them. */
export const open = new Set<View>()
export const boards = () => [...open].map((v) => v.board)

let last = 0
const EVERY = 3000
/**
 * A waiting helper is looked at every few seconds, and finding its git project takes several git
 * runs (in Ubuntu, each was a wsl.exe of its own). While it only waits, the last look at its folder
 * serves for this long; before it really starts, the folder is looked at again.
 */
export const PROJECT_REUSE_MS = 30_000
const looked = new Map<string, { at: number; own: Project }>()
async function projectOf(folder: string, waiting: boolean, find = project) {
  const hit = looked.get(folder)
  if (waiting && hit && Date.now() - hit.at < PROJECT_REUSE_MS) {
    return { own: hit.own, reused: true }
  }
  const own = await find(folder)
  looked.delete(folder)
  if (looked.size >= 64) {
    looked.delete(looked.keys().next().value!)
  }
  looked.set(folder, { at: Date.now(), own })
  return { own, reused: false }
}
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
  n.task.wish.spec += `\n\n${text}`
  add(n, text, from)
  return true
}

/** Copies live outside every project, on the disk the project is on. */
function copiesAt(view: View, folder: string) {
  const inUbuntu = windows && folder.startsWith('/')
  const home = inUbuntu ? (guestHome() ?? '/tmp') : terminalHome
  return inUbuntu
    ? ubuntuShare(`${home}/.local/share/director/copies`)
    : view.dataPath
      ? join(view.dataPath, 'copies')
      : join(home, '.local/share/director/copies')
}

type Entry = { manual: boolean; force?: boolean; by: Chat[] }
type Data = Awaited<ReturnType<typeof checkStart>>
export type Entered = { data?: Data; told: string[] }

/** Gets everything a start needs, or marks what it waits for and gives nothing. */
export async function enter(
  view: View,
  n: Chat,
  { manual, force, by }: Entry,
  noCopy = ''
): Promise<Entered | undefined> {
  const wish = n.task?.wish
  const { mode } = teamOf(view.settings)
  const at = n.folder || view.folder
  const rules = !!wish && mode !== 'off'
  const looks = rules && !wish.reads && !noCopy && !n.task?.copy
  const { own, reused } = looks
    ? await projectOf(at, n.task?.waits !== undefined)
    : { own: { copies: false, why: noCopy } as Project, reused: false }
  const named = rules && wish.files ? await readListAsync(wish.files, at) : []
  const files =
    !rules || wish.reads ? [] : named.length || own.copies ? named : [await locateAsync(at, '/')]
  const ids = by.map((b) => b.id)
  const since = n.task?.waits?.since
  const look = () =>
    plan(
      boards(),
      { files, by: ids, copyOf: own.copies ? own.top : undefined, id: n.id, since },
      Date.now()
    )
  const wait = (what: 'room' | 'files', line: string, who?: string) => {
    n.task!.waits = { for: what, who, since: since ?? Date.now() }
    n.line = line
  }
  const blocked = () => {
    const { taken } = look()
    if (taken.length) {
      wait('files', waitText(taken, at, Date.now()), taken[0].who.id)
    }
    return taken.length > 0
  }
  if (blocked()) {
    return
  }
  const queue = [...open].flatMap(waiting).filter((x) => x.task!.waits!.for === 'room' && x !== n)
  const destination = own.copies ? copiesAt(view, own.top) : ''
  let release: (() => void) | undefined
  let data: Data
  try {
    // Who came first starts first, when both need the same plan.
    if (!manual && since === undefined && queue.some((x) => x.agent === n.agent)) {
      throw new CapacityError('An earlier request for this plan is waiting.')
    }
    if (own.copies) {
      const copy = await reserveCopy(own, destination)
      if (copy.why) {
        throw new CapacityError(copy.why)
      }
      release = copy.release
    }
    data = await checkStart(
      force,
      manual,
      {
        id: n.id,
        agent: n.agent,
        model: n.model,
        project: view.folder,
        folder: at,
        side: view.wsl ? 'ubuntu' : undefined
      },
      view.settings
    )
  } catch (e) {
    release?.()
    if (!(e instanceof CapacityError) || manual || !wish || mode !== 'automatic') {
      throw e
    }
    const before = queue.filter((x) => x.task!.waits!.since < (since ?? Infinity)).length
    wait('room', `Waiting for room, ${before + 1} of ${queue.length + 1}. ${e.message}`.trim())
    return
  }
  // Looked at again: an edit may have come between.
  if (!live(n) || blocked()) {
    release?.()
    releaseSlot(data?.slot)
    return
  }
  // It starts now: a project seen up to PROJECT_REUSE_MS ago is looked at once more. One that
  // changed waits for the next round, which then plans with what is there now.
  if (reused && JSON.stringify((await projectOf(at, false)).own) !== JSON.stringify(own)) {
    release?.()
    releaseSlot(data?.slot)
    return
  }
  const told: string[] = []
  if (wish) {
    const { also } = look()
    begin(n, files, by, Date.now())
    n.task!.reads = wish.reads || undefined
    if (also.length) {
      told.push(alsoText(also, at, Date.now()))
    }
  }
  if (own.copies) {
    try {
      const made = await makeCopy(own, destination, n, Date.now())
      n.task!.copy = made.copy
      n.folder = made.folder
      begin(n, intoCopy(files, made.copy), by, Date.now())
      told.unshift(made.told)
    } catch (e) {
      // Then it works in the project itself, by the rules of a folder without git.
      releaseSlot(data?.slot)
      n.task!.files = undefined
      return enter(view, n, { manual, force, by }, e instanceof Error ? e.message : 'No copy')
    } finally {
      release?.()
    }
  }
  if (n.task && live(n)) {
    n.task.waits = undefined
  }
  last = Date.now()
  return { data, told }
}

/** A start that came to nothing gives everything back. */
export async function leave(n: Chat, got?: Entered) {
  releaseSlot(got?.data?.slot)
  n.archived = true
  if (n.task?.copy) {
    await removeCopy(boards(), n).catch(() => undefined)
  }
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
  if (busy || (now >= seen && now - seen < EVERY) || now - last < APART) {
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
      const parent = view.board.nodes.find((p) => p.id === n.parent)
      const wait = n.task.waits
      let got: Entered | undefined
      try {
        got = await enter(view, n, { manual: false, by: parent ? [parent] : [] })
        if (got) {
          if (!open.has(view) || !live(n)) {
            releaseSlot(got.data?.slot)
            n.task.waits = wait
            if (n.archived && n.task.copy) {
              await removeCopy(boards(), n).catch(() => undefined)
            }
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
