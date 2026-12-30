// Opening the app brings agents back with their own chats. After a build change Claude can continue
// interrupted work by itself, and Codex is told that it was cut off (fact-line.ts). What the person paused stays paused except for each tab’s Director.
import { existsSync } from 'node:fs'
import { capacityNow } from './capacity'
import { discover, guest } from './runtime'
import { critical, recorder } from './signals'
import { buildStamp, paused, updatedNote, wake, type Host } from './resume'
import type { Chat, View } from './shared'

export const OPENING = 'Opening'
export const ROOM = 'Waiting for free'
/** The next one starts when this one stands at its prompt, or after this long. */
const EACH = 6000
const BETWEEN = 700
const LOOK = 5000
/** No reading of the computer comes: it is opened all the same. */
const BLIND = 20000
/** A cold Ubuntu or a computer that just started answers late. */
const SLOW = 20000

export type Tab = { view: View; host: Host & { preflight: (ms?: number) => Promise<void> } }
type Clock = { wait: (ms: number) => Promise<void>; now: () => number }
const real: Clock = {
  wait: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => Date.now()
}

// Remember which turns were interrupted before the Director’s pause is cleared for reopening.
const interrupted = new WeakSet<Chat>()

/** Marks who comes back, at once: from the first picture on nobody reads "Paused". */
export function expectAll(view: View) {
  for (const n of view.board.nodes) {
    if (n.cut && !n.held && !n.escaped && (n.agent === 'claude' || n.cut !== 'question')) {
      interrupted.add(n)
    }
  }
  const director = view.board.nodes[0]
  if (director && !director.parent && !director.archived && !director.removed) {
    // One whose first words never went in waits for the person (setup.ts).
    director.held = (director.held && !!director.deferred?.text) || undefined
    if (!director.interactive && ['Idle', 'Stopped', 'Failed', 'Done'].includes(director.state)) {
      director.state = 'Paused'
    }
  }
  for (const n of paused(view.board.nodes)) {
    Object.assign(n, { state: 'Starting', line: OPENING, coming: 'waits' })
  }
}

const waits = (view: View, n: Chat) =>
  n.coming === 'waits' && view.board.nodes.includes(n) && !n.held && !n.archived && !n.closing

export function failed(n: Chat, reason: string) {
  Object.assign(n, { state: 'Paused', line: reason, coming: undefined })
}

/** Why none of this tab can open, in plain words; nothing when it can. */
export function obstacle(view: View, agent: Chat['agent']) {
  if (!guest(view.folder) && !existsSync(view.folder)) {
    return `The folder ${view.folder} is not there any more.`
  }
  if (!view.available.length && view.error) {
    return view.error
  }
  if (!view.available.includes(agent)) {
    return `${agent === 'claude' ? 'Claude' : 'Codex'} was not found on this computer.`
  }
}

/** Try again: what was missing may be there now. */
export async function lookAgain(
  view: View,
  n: Chat,
  preflight: () => Promise<void>,
  update: () => void
) {
  if (!view.available.includes(n.agent) || view.error) {
    await discover(view, view.wsl).then(
      () => (view.error = undefined),
      () => (view.error ??= 'Check that Ubuntu can access this folder.')
    )
  }
  const why =
    obstacle(view, n.agent) ??
    (await preflight().then(
      () => undefined,
      (err: Error) => err.message
    ))
  if (why) {
    failed(n, why)
    update()
  }
  return !why
}

type Entry = { tab: Tab; n: Chat }
export function inOrder(tabs: Tab[], shown?: View): Entry[] {
  const rank = ({ tab, n }: Entry) =>
    tab.view !== shown
      ? 2 + n.depth
      : n === tab.view.board.nodes[0]
        ? 0
        : n.id === tab.view.selected
          ? 1
          : 2 + n.depth
  return tabs
    .flatMap((tab) =>
      tab.view.board.nodes.filter((n) => n.coming === 'waits').map((n) => ({ tab, n }))
    )
    .sort((a, b) => rank(a) - rank(b))
}

export function comeback(
  update: () => void,
  shown: () => View | undefined,
  over: () => boolean = () => false,
  clock = real,
  room: () => Promise<string> = capacityNow
) {
  let line: Promise<unknown> = Promise.resolve()
  async function space({ tab, n }: Entry) {
    const from = clock.now()
    while (!tab.view.settings?.force && waits(tab.view, n) && !over()) {
      const why = await room()
      if (!why || (why === 'reading' && clock.now() - from >= BLIND)) {
        return
      }
      const next = why === 'reading' ? OPENING : `${ROOM} ${why}`
      if (n.line !== next) {
        n.line = next
        update()
      }
      await clock.wait(LOOK)
    }
  }
  async function bring(tabs: Tab[], updated: boolean) {
    const ready = new Map<Tab, string>()
    let count = 0
    for (const entry of inOrder(tabs, shown())) {
      const { tab, n } = entry
      if (tab.view !== shown() || n !== tab.view.board.nodes[0]) {
        await space(entry)
      }
      if (over()) {
        return count
      }
      if (!waits(tab.view, n)) {
        continue
      }
      if (!ready.has(tab)) {
        const error = await tab.host.preflight(SLOW).then(
          () => '',
          (err: Error) => err.message
        )
        ready.set(tab, error)
      }
      if (over() || !waits(tab.view, n)) {
        continue
      }
      const why = obstacle(tab.view, n.agent) ?? ready.get(tab)
      if (why) {
        critical(updated ? 'update recovery failed' : 'chat resume', 'comeback')
        failed(n, why)
        update()
        continue
      }
      count += wake([n], tab.host, update, updated && interrupted.has(n))
      const from = clock.now()
      do {
        await clock.wait(BETWEEN)
      } while (n.coming && clock.now() - from < EACH && !over())
    }
    return count
  }
  return {
    /** Tabs brought back later, when their Ubuntu answers, wait for those before them. */
    open(tabs: Tab[], before?: string) {
      const now = buildStamp()
      const updated = !!before && !!now && before !== now
      const record = recorder('startup')
      record(updated ? 'started after an update' : 'started')
      tabs.forEach((tab) => (tab.view.build = now))
      const done = line.then(async () => {
        const count = await bring(tabs, updated)
        record(`brought back ${count}`)
        if (count && updated && !over()) {
          tabs.forEach((tab) => (tab.view.setupNotice = updatedNote(count)))
          update()
        }
        return count
      })
      line = done.catch(() => undefined)
      return done
    }
  }
}
