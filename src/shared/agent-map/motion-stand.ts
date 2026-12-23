// Where every row of the map stands at one moment of a movement.
import type { Cell } from './branches'
import { at, type Ramp } from './motion-ramp'

/**
 * A cell with what its line needs: the edges of both marks, how far its half stands from its agent's,
 * and its left edge on the map, in pixels.
 */
export type Place<T> = Cell<T> & {
  edge: number
  from: number
  apart: number
  turn: number
  x: number
}
export type MapNode = { id: string; parent: string | null }
export type Track<T> = {
  place: Place<T>
  /** Where it goes at `swap`, when nothing of it shows: it never slides across other names. */
  next?: Place<T>
  swap: number
  leaving: boolean
  y: Ramp
  /** Held so many rows below another one instead, which may be moving itself. */
  hold?: { id: string; off: number }
  show: Ramp
  line: Ramp
  /** Pixels it still shows beside its place, while it changes sides. */
  slide?: Ramp
  /** Those that stood under and over it when it began to go: all keep their distance until it is gone. */
  under: string[]
  over: string[]
  /** How many rows they may stand over it while none of it is there. */
  reach: number
  /** Pixels of its line that stand anyway, because the line of a brother runs there. */
  kept: number
}
/** Those whose lines run down together: one agent's helpers in one half. */
export const half = <T extends MapNode>(c: Place<T>) => `${c.node.parent},${c.side}`
/** In two halves beside each other, so one never stands over the other. */
export const beside = <T>(a: Place<T>, b: Place<T>) =>
  a.left.share + a.width.share <= b.left.share || b.left.share + b.width.share <= a.left.share

/**
 * The row each stands in at t. Whatever was cut short, nobody comes closer than a row to one that shows
 * above it. One that only begins to come, or is nearly gone, still or already gives its room.
 */
export function stand<T extends MapNode>(tracks: ReadonlyMap<string, Track<T>>, t: number) {
  const y = new Map<string, number>()
  const floor = new Map<string, number>()
  const own = (s: Track<T>) => (s.hold ? (y.get(s.hold.id) ?? 0) + s.hold.off : at(s.y, t))
  const order = [...tracks].toSorted(([, a], [, b]) => a.place.line - b.place.line)
  const going = order.filter(([, s]) => s.leaving || s.next)
  const stay = order.filter(([, s]) => !s.leaving && !s.next)
  const below = (id: string, s: Track<T>) => y.get(id)! + 1 - (1 - at(s.line, t)) * s.reach
  // Who goes hangs on one that stays, and holds up those under it: the second look settles both.
  for (let look = 0; look < 2; look++) {
    for (const [id, s] of stay) {
      let here = Math.max(own(s), floor.get(id) ?? 0)
      for (const [other, o] of stay) {
        if (o.place.line < s.place.line && !beside(o.place, s.place)) {
          here = Math.max(here, below(other, o))
        }
      }
      y.set(id, here)
    }
    for (const [id, s] of going) {
      const above = s.over.filter((o) => y.has(o)).map((o) => below(o, tracks.get(o)!) - 0.1)
      y.set(id, Math.max(own(s), ...above))
      for (const u of s.under) {
        floor.set(u, Math.max(floor.get(u) ?? 0, below(id, s)))
      }
    }
  }
  return y
}

/**
 * For those that begin to come or go at t: how far the others may still stand over them, so that at this
 * moment nobody has to move, and at the end everybody can be where it belongs.
 */
export function makeRoom<T extends MapNode>(
  tracks: ReadonlyMap<string, Track<T>>,
  begun: ReadonlySet<string>,
  t: number
) {
  for (const id of begun) {
    tracks.get(id)!.reach = 9999
  }
  const y = stand(tracks, t)
  for (const id of begun) {
    const s = tracks.get(id)!
    const out = s.leaving || !!s.next
    const missing = Math.max(0.001, 1 - at(s.line, t))
    let reach = 1
    for (const [other, o] of tracks) {
      const under = out
        ? s.under.includes(other)
        : !o.leaving && !o.next && o.place.line > s.place.line && !beside(s.place, o.place)
      if (under) {
        reach = Math.max(reach, (1 + y.get(id)! - y.get(other)!) / missing)
        if (out) {
          const end = (tracks.get(s.hold!.id)?.place.line ?? 0) + s.hold!.off
          reach = Math.max(reach, 1 + end - o.place.line)
        }
      }
    }
    s.reach = reach
  }
}
