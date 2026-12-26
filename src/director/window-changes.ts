// The window has the whole view once; after that only what changed goes to it. The same for a
// connected computer (remote-view.ts).
import { apply, changes, type Step } from './state-changes'
import { passOver } from './settled'
import type { View } from './shared'

type Dict = Record<string, unknown>
/** Steps from the update numbered `from` to this one. From 0: from nothing, so it is whole. */
export type Update = { from: number; sent: number; steps: Step[] }

/** The main process: it knows what the window has. */
export function windowFeed(send: (update: Update) => void, later?: () => void) {
  const pass = later && passOver(later)
  let shown: Dict = {}
  let from = 0
  let sent = 0
  return {
    tell(view: View) {
      const steps = changes(shown, view, pass?.next(!from))
      if (steps.length) {
        try {
          send({ from, sent: ++sent, steps })
        } catch (error) {
          // The window does not have these steps: the next update is whole.
          this.again()
          throw error
        }
        from = sent
      }
      return steps.length > 0
    },
    /** Whether the window, which has this number, has everything that went to it. */
    has: (have?: number) => have === sent,
    /** A window that begins anew, or that missed something, gets the whole view next. */
    again() {
      shown = {}
      from = 0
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
