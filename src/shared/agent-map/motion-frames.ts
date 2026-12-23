// One frame of a movement: what the page has to draw.
import { pathOf, type Sizes } from './motion-path'
import { at } from './motion-ramp'
import { half, type MapNode, type Track } from './motion-stand'

export type Frame = {
  id: string
  at: number
  show: number
  kind?: 'mark' | 'bend' | 'across'
  /** Rows up to where its line starts, and how many pixels of it are drawn if not all. */
  up: number
  drawn?: number
  /** Pixels beside its place while it slides over, and how far its line then has to reach across. */
  dx?: number
  across?: number
}
/** `y` is the row each stands in, on whole pixels, and `above` says whose mark its line comes from. */
export function framesOf<T extends MapNode>(
  tracks: ReadonlyMap<string, Track<T>>,
  y: ReadonlyMap<string, number>,
  above: (s: Track<T>) => string,
  t: number,
  z: Sizes,
  calm: boolean
) {
  const last = new Map<string, string>()
  const order = [...tracks].toSorted((a, b) => y.get(a[0])! - y.get(b[0])!)
  return order.map(([id, s]): Frame => {
    const shift = (s: Track<T> | undefined) => (s?.slide ? at(s.slide, t) : 0)
    const dx = shift(s)
    const row = { id, at: y.get(id)!, show: at(s.show, t), ...(dx && { dx }) }
    if (!s.place.branch) {
      return { ...row, up: 0 }
    }
    const from = y.get(above(s))!
    // A line that stands hangs on the one before it, if that stands too, as in a map at rest.
    const whole = !s.leaving && !s.next && t >= s.line.t1
    const before = whole ? last.get(half(s.place)) : undefined
    if (whole) {
      last.set(half(s.place), id)
    }
    const side = s.place.side
    // Sliding over from the right half, the first of them still reaches across to its agent's line.
    const off = dx - shift(tracks.get(above(s)))
    const across = !before && !side && off > 0.5 ? off : undefined
    const far = side || across !== undefined
    const kind = before ? 'bend' : far ? 'across' : 'mark'
    const up = row.at - (before ? y.get(before)! : far ? from + 1 : from)
    if (whole || calm || off) {
      return { ...row, kind, up, ...(across !== undefined && { across }) }
    }
    const p = pathOf(s.place, row.at - from, z)
    return { ...row, kind, up, drawn: s.kept + at(s.line, t) * (p.all - s.kept) }
  })
}
