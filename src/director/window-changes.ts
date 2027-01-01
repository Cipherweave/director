// The window has the whole view once; after that only what changed goes to it. The same for a
// connected computer (remote-view.ts).
import { apply, changes, type Known, type Step } from './state-changes'
import { passOver } from './settled'
import type { View } from './shared'

type Dict = Record<string, unknown>
/** Steps from the update numbered `from` to this one. From 0: from nothing, so it is whole. */
export type Update = { from: number; sent: number; steps: Step[] }

/** What the window shows of an entry that never changes, and the turn that is on (windowBoards). */
type Kept = { kept: (v: object) => boolean; turn: () => number }
/** Of a long chat the last messages are always looked at: only there a running step can end. */
export const LATEST = 300
/** What hardly ever changes is looked at in so many turns, a few entries at a time. */
export const TURNS = 20
/** Old messages that have their turn together. */
const BLOCK = 128

/**
 * The main process: it knows what the window has. `later` asks for one more look, as this one passed
 * over agents that are long over. `boards` instead says which agents are the very same as in the
 * last picture, and whose turn it is among the old messages.
 */
export function windowFeed(send: (update: Update) => void, later?: () => void, boards?: Kept) {
  const over = later && passOver(later)
  let known = boards && compared(boards)
  let shown: Dict = {}
  let from = 0
  let sent = 0
  return {
    tell(view: View) {
      try {
        const steps = changes(shown, view, known ?? over?.next(!from))
        if (steps.length) {
          if (!from) known?.prime(view, shown as View)
          send({ from, sent: ++sent, steps })
          from = sent
        }
        return steps.length > 0
      } catch (error) {
        // A failed comparison or send leaves the two copies out of step.
        this.again()
        throw error
      }
    },
    /** Whether the window, which has this number, has everything that went to it. */
    has: (have?: number) => have === sent,
    /** A window that begins anew, or that missed something, gets the whole view next. */
    again() {
      shown = {}
      known = boards && compared(boards)
      from = 0
    }
  }
}

function compared({ kept, turn }: Kept): Known & { prime: (next: View, before: View) => void } {
  /** For an agent the window has: which one it was last made equal to. */
  const agents = new WeakMap<object, unknown>()
  /** For a long list the window has: what it was made equal to, and in which turn. */
  type Was = { list: unknown[]; first: unknown; last: unknown; length: number; turn: number }
  const lists = new WeakMap<object, Was>()
  const isObject = (v: unknown): v is object => !!v && typeof v === 'object'
  function remember(next: unknown[], before: object) {
    const { length } = next
    if (length > LATEST) {
      lists.set(before, {
        list: next,
        first: next[0],
        last: next[length - 1],
        length,
        turn: turn()
      })
    } else {
      lists.delete(before)
    }
  }
  return {
    prime(next, before) {
      // A whole update copied these entries without comparing them one by one.
      next.board?.nodes?.forEach((node, at) => {
        const sent = before.board.nodes[at]
        if (kept(node)) agents.set(sent, node)
        const messages = node?.messages
        if (Array.isArray(messages) && messages.length > LATEST) remember(messages, sent.messages)
      })
    },
    skip: (next, before) => isObject(before) && agents.get(before) === next,
    equal(next, before, key) {
      if (key === 'messages' && Array.isArray(next) && isObject(before)) {
        remember(next, before)
      } else if (typeof key === 'number' && isObject(before)) {
        if (isObject(next) && kept(next)) {
          agents.set(before, next)
        } else {
          agents.delete(before)
        }
      }
    },
    parts(next, before, key) {
      if (key !== 'messages') {
        return
      }
      const was = lists.get(before)
      const now = turn()
      // Only one that has grown at its end, or not at all, still has everything at its old place.
      const grown =
        was?.list === next &&
        was.length === before.length &&
        was.length <= next.length &&
        was.first === next[0] &&
        was.last === next[was.length - 1]
      if (!grown || now - was.turn >= TURNS) {
        return
      }
      const end = Math.max(0, was.length - LATEST)
      const places: [number, number][] = []
      for (let missed = was.turn + 1; missed <= now; missed++) {
        for (let at = (missed % TURNS) * BLOCK; at < end; at += TURNS * BLOCK) {
          places.push([at, Math.min(end, at + BLOCK)])
        }
      }
      return { places, end }
    }
  }
}

/** The window: each update makes a new view that shares with the last one all that stayed the same. */
export function windowState(show: (view: View) => void, ask: () => Promise<unknown>) {
  let view: Dict = {}
  let have = 0
  let asking = false
  function take({ from, sent, steps }: Update) {
    if (sent <= have) {
      return
    }
    if (from && from !== have) {
      if (!asking) {
        asking = true
        const done = () => (asking = false)
        void ask().then(done, done)
      }
      return
    }
    view = next(from ? view : {}, steps)
    have = sent
    show(view as View)
  }
  return { take, have: () => have }
}

function next(old: Dict, steps: Step[]) {
  const fresh = new Set<unknown>()
  const own = (v: Dict) => {
    if (fresh.has(v)) {
      return v
    }
    const copy = (Array.isArray(v) ? v.slice() : { ...v }) as Dict
    fresh.add(copy)
    return copy
  }
  const view = own(old)
  let moved = 0
  for (const step of steps) {
    // A change inside a list is made in the list itself, any other in what holds the place.
    const [place, at, gone] = step
    let holder = view
    // Each step may go deeper than the last: nobody can draw what lies thousands deep.
    if (place.length > 50) {
      throw new Error('Too deep.')
    }
    for (const key of step.length === 4 ? place : place.slice(0, -1)) {
      if (!within(holder, key) || !holder[key] || typeof holder[key] !== 'object') {
        throw new Error('No such place.')
      }
      holder = holder[key] = own(holder[key] as Dict) as never
    }
    if (step.length === 4) {
      const list: unknown = holder
      const room = Array.isArray(list) ? list.length : -1
      if (!(whole(at) && whole(gone) && at + gone <= room && Array.isArray(step[3]))) {
        throw new Error('No such place in this list.')
      }
      // A tiny step moves all that comes behind its place: many of them in a long list take minutes.
      moved += room - (at as number) + (step[3] as unknown[]).length
      if (moved > MOVES) {
        throw new Error('Too much for one update.')
      }
    } else if (!place.length || (Array.isArray(holder) && !within(holder, place.at(-1)!))) {
      throw new Error('No such place.')
    }
    apply(view, [step])
  }
  return view
}

/** Eight hundred changes in a list of 11,774 agents; an update of ours has a few for each list. */
const MOVES = 10000000
const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
/**
 * A place that is there. The steps may come from anybody's computer (remote-view.ts): a list given a
 * place far behind its end, or a new `length`, becomes that long and holds up the whole program.
 */
const within = (holder: Dict | unknown[], key: unknown) =>
  Array.isArray(holder)
    ? whole(key) && key < holder.length
    : typeof key === 'string' && Object.hasOwn(holder, key)
