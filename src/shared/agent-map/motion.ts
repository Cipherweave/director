// How the map moves when an agent comes, goes or changes its place: one movement of about a third of a
// second. A new line draws itself from the agent above to the new mark, then mark and name fade in;
// leaving is the reverse, then the gap closes. Every frame is worked out from where the rows stand in
// it, so a line and its mark never come apart, also when a movement is cut short.
import { framesOf, type Frame } from './motion-frames'
import { pathOf, type Sizes } from './motion-path'
import { at, onward, ramp, still, type Ramp } from './motion-ramp'
import { beside, half, makeRoom, stand, type MapNode, type Place, type Track } from './motion-stand'

export type { Frame, Place }

const FADE = 100
const GO = 140
const GLIDE = 190
/** One step in, as in rows.css. */
const STEP = 22
/** Who only changes its place goes and comes in the time of one movement. */
const SWIFT = { fade: 0.7, line: 0.55 }
const USUAL = { fade: 1, line: 1 }
const REST = { swap: 0, leaving: false, under: [], over: [], reach: 1, kept: 0 }
/** Where in the map a place is: only a new width or a change of sides makes it another one. */
const seat = <T extends MapNode>(c: Place<T>) =>
  [c.side, c.indent, c.left.share, c.width.share].join()
const markX = <T extends MapNode>(c: Place<T>) => c.x + c.indent * STEP
/** A long line across the map takes a little longer than a short one down. */
const draw = (px: number) => 160 + Math.min(70, px / 6)

const teamOf = <T extends MapNode>(cells: Place<T>[]) =>
  cells.map((c) => `${c.node.id}<${c.node.parent}`).join()

export class Motion<T extends MapNode> {
  private tracks = new Map<string, Track<T>>()
  private root = ''
  private team = ''
  private end = still(0)
  private until = 0
  private calm = false

  private now = 0

  moving = (t: number) => t < this.until
  rows = (t: number) => at(this.end, t)

  place = (id: string) => this.tracks.get(id)?.place
  /** The rows to draw: those that stay, at the place they show now, and those that are leaving. */
  places(cells: Place<T>[]) {
    const here = new Set(cells.map((c) => c.node.id))
    const gone = [...this.tracks].filter(([id]) => !here.has(id))
    const rows = cells.map((c) => {
      const s = this.tracks.get(c.node.id)
      return { place: s?.next ? { ...s.place, node: c.node } : c, leaving: false }
    })
    return {
      rows: [...rows, ...gone.map(([, s]) => ({ place: s.place, leaving: true }))],
      rest: !this.moving(this.now) && teamOf(cells) === this.team
    }
  }
  /** Who its line comes from: an agent that leaves holds only those that go with it. */
  private above(s: Pick<Track<T>, 'place' | 'next' | 'leaving'>) {
    const id = s.place.node.parent ?? ''
    const on = this.tracks.get(id)
    return on && (!on.leaving || s.leaving || s.next) ? id : this.root
  }
  private y = (id: string, t: number) => this.stand(t).get(id)!
  private seen = { t: -1, y: new Map<string, number>() }
  private stand(t: number) {
    if (this.seen.t !== t) {
      this.seen = { t, y: stand(this.tracks, t) }
    }
    return this.seen.y
  }
  /** The way its line takes now, and how much of it is drawn. */
  private line(id: string, s: Track<T>, t: number, z: Sizes) {
    const p = pathOf(s.place, this.y(id, t) - this.y(this.above(s), t), z)
    return { ...p, drawn: s.kept + at(s.line, t) * (p.all - s.kept) }
  }
  /** How far the common line of one half is drawn, in pixels from the agent above. */
  private trunk(of: Place<T>, t: number, z: Sizes) {
    let most = 0
    for (const [id, s] of this.tracks) {
      if (s.place.branch && half(s.place) === half(of)) {
        const p = this.line(id, s, t, z)
        most = Math.max(most, Math.min(p.trunk, p.drawn))
      }
    }
    return most
  }
  private settle(cells: Place<T>[], rows: number) {
    const whole = { ...REST, show: still(1), line: still(1) }
    this.tracks = new Map(cells.map((c) => [c.node.id, { ...whole, place: c, y: still(c.line) }]))
    this.end = still(rows)
    this.until = 0
    this.seen.t = -1
  }
  /** Mark and name fade, then the line goes back as far as no other one needs it. Gives the end. */
  private out(id: string, s: Track<T>, t: number, z: Sizes, needed: number, pace = USUAL) {
    const p = this.line(id, s, t, z)
    const kept = s.place.branch ? Math.min(p.trunk, p.drawn, needed) : 0
    const left = p.all > kept ? (p.drawn - kept) / (p.all - kept) : 0
    const fade = t + FADE * pace.fade * at(s.show, t)
    const back = this.calm ? fade : fade + GO * pace.line * left
    s.show = ramp(at(s.show, t), 0, t, fade)
    s.kept = kept
    s.line = this.calm ? still(1) : ramp(left, 0, fade, back)
    return back
  }
  /** The line draws itself from where a brother's ends, then mark and name fade in. */
  private into(s: Track<T>, kept: number, t: number, px: number, pace = USUAL) {
    const shown = at(s.show, t)
    const done = this.calm ? t : t + draw(px) * pace.line
    s.kept = kept
    s.line = this.calm ? still(1) : ramp(at(s.line, t), 1, t, done)
    s.show = ramp(shown, 1, done, done + FADE * pace.fade * (1 - shown))
    this.until = Math.max(this.until, s.show.t1)
  }
  /**
   * The map has to look like this from now on. At once for the first team and for another one, and when
   * only a new width changed the places: then the hand that drags the edge is the movement.
   * True if the rows must be drawn anew, because one of them first has to go from where it is.
   */
  plan(
    cells: Place<T>[],
    rows: number,
    t: number,
    z: Sizes,
    how: { calm?: boolean; now?: boolean }
  ) {
    const here = new Map(cells.map((c) => [c.node.id, c]))
    const team = teamOf(cells)
    this.now = t
    const same = team === this.team
    const other = cells[0]?.node.id !== this.root
    this.team = team
    this.root = cells[0]?.node.id ?? ''
    // Another agent above it: it goes and comes again. Another side under the same one: it slides over.
    const moves = new Set<string>()
    const slides = new Set<string>()
    let reseated = false
    for (const c of cells) {
      const s = this.tracks.get(c.node.id)
      if (!s) {
        continue
      }
      const was = s.next ?? s.place
      const other = was.node.parent !== c.node.parent
      const beside = seat(was) !== seat(c)
      reseated ||= other || beside
      if (s.next || other || moves.has(c.node.parent ?? '')) {
        moves.add(c.node.id)
      } else if (beside) {
        slides.add(c.node.id)
      }
    }
    if (other || how.now || (same && reseated)) {
      this.settle(cells, rows)
      return false
    }
    if (same) {
      for (const c of cells) {
        const s = this.tracks.get(c.node.id)!
        s[s.next ? 'next' : 'place'] = c
      }
      return false
    }
    this.calm = !!how.calm
    const asked = moves.size
    const was = new Map([...this.tracks.keys()].map((id) => [id, this.y(id, t)]))
    // All that is asked of the map as it stands is asked before anything in it changes.
    const trunks = new Map(cells.map((c) => [half(c), this.trunk(c, t, z)]))
    const gone = [...this.tracks].filter(([id]) => !here.has(id))
    // What goes first gives the new ones their room.
    const lead = gone.some(([, s]) => !s.leaving) || moves.size ? (this.calm ? FADE : 80) : 0
    const glide = (r: Ramp, b: number) => {
      const t0 = this.calm ? t + lead : b > at(r, t) || moves.size ? t : t + 110
      const t1 = this.calm ? t0 : t0 + GLIDE
      this.until = Math.max(this.until, t1)
      return onward(r, b, t, t0, t1)
    }
    const below = (c: Place<T>) => c.line - (here.get(c.node.parent ?? '') ?? cells[0]).line
    const depth = new Map<string, number>()
    for (const c of cells) {
      if (c.branch && !slides.has(c.node.id)) {
        depth.set(half(c), Math.max(depth.get(half(c)) ?? 0, pathOf(c, below(c), z).trunk))
      }
    }
    /** While it goes it keeps its distance to the nearest agent above that stays. */
    const hold = (id: string) => {
      let on = this.above({ ...this.tracks.get(id)!, leaving: true })
      while (on !== this.root && (!here.has(on) || moves.has(on))) {
        on = this.above({ ...this.tracks.get(on)!, leaving: true })
      }
      return { id: on, off: was.get(id)! - was.get(on)! }
    }
    const holds = [...gone.map(([id]) => id), ...moves].map((id) => [id, hold(id)] as const)
    // All that leave are gone at one moment, so nothing is left without what it hangs on.
    let [swap, end] = [0, 0]
    for (const [id] of holds) {
      const s = this.tracks.get(id)!
      const back =
        s.leaving || s.next
          ? s.swap
          : this.out(id, s, t, z, depth.get(half(s.place)) ?? 0, here.has(id) ? SWIFT : USUAL)
      if (here.has(id)) {
        swap = Math.max(swap, back)
      } else {
        end = Math.max(end, back)
      }
    }
    if (this.calm) {
      swap = Math.max(swap, end)
    }
    const begun = new Set<string>()
    for (const [id, hold] of holds) {
      const s = this.tracks.get(id)!
      if (!s.leaving && !s.next) {
        const own = was.get(id)!
        const near = cells.filter(
          (c) => was.has(c.node.id) && !slides.has(c.node.id) && !beside(c, s.place)
        )
        const others = near.map((c) => c.node.id).filter((x) => !moves.has(x))
        s.under = others.filter((x) => was.get(x)! > own + 0.9)
        s.over = others.filter((x) => was.get(x)! < own - 0.9)
        begun.add(id)
      }
      const next = here.get(id)
      Object.assign(s, { hold, next, swap: next ? swap : end, leaving: !next })
    }
    this.until = Math.max(this.until, swap, end)
    const slid = slides.size > 0 || [...this.tracks.values()].some((s) => s.slide)
    for (const c of cells) {
      const id = c.node.id
      const s = this.tracks.get(id)
      const on = this.above({ place: c, leaving: false })
      if (!s) {
        const off = below(c)
        const track: Track<T> = {
          ...REST,
          place: c,
          y: still(c.line),
          hold: { id: on, off },
          show: still(0),
          line: still(0)
        }
        const p = pathOf(c, off, z)
        const kept = Math.min(p.trunk, trunks.get(half(c))!)
        this.into(track, kept, this.tracks.get(on)!.next ? swap : t + lead, p.all - kept)
        this.tracks.set(id, track)
        begun.add(id)
      } else if (!moves.has(id)) {
        if (s.leaving) {
          // It comes back: its line goes on from where it was. Nearly gone, and another row slid to where
          // it stood: it comes like a new one, else that row would have to make room in one frame.
          const p = this.line(id, s, t, z)
          const anew = slid && at(s.show, t) < 0.1
          s.leaving = false
          begun.add(id)
          s.kept = 0
          s.line = still(anew ? 0 : p.all ? p.drawn / p.all : 1)
          if (anew) {
            s.show = still(0)
          }
          this.into(s, 0, t, anew ? p.all : p.all - p.drawn, { fade: 1, line: 1 - at(s.line, t) })
        }
        if (slides.has(id)) {
          // Those that go fade first, so no name slides over another one.
          const off = markX(s.place) - markX(c) + (s.slide ? at(s.slide, t) : 0)
          const t0 = t + (this.calm ? lead : gone.length || moves.size ? FADE : 0)
          const t1 = this.calm ? t0 : t0 + GLIDE
          s.slide = ramp(off, 0, t0, t1)
          this.until = Math.max(this.until, t1)
        }
        s.place = c
        const now = was.get(id)!
        const pushed = !s.hold && Math.abs(now - at(s.y, t)) > 0.001
        if (pushed || (s.hold ? s.hold.id !== on || s.hold.off !== below(c) : s.y.b !== c.line)) {
          s.y = glide(s.hold || pushed ? still(now) : s.y, c.line)
          s.hold = undefined
        }
      }
    }
    this.end = this.end.b === rows ? this.end : glide(this.end, rows)
    this.until = Math.max(this.until, asked && swap + 1)
    makeRoom(this.tracks, begun, t)
    this.seen.t = -1
    return asked > 0 || slides.size > 0
  }
  /** Takes the steps due at t. True if the rows must be drawn anew, because one left or changed its place. */
  step(t: number, z: Sizes) {
    this.now = t
    const due = [...this.tracks.values()].filter((s) => s.next && t >= s.swap)
    const kept = due.map((s) => this.trunk(s.next!, t, z))
    for (const s of due) {
      s.place = s.next!
      s.next = undefined
    }
    due.forEach((s, i) => {
      const on = this.above(s)
      const off = s.place.line - this.tracks.get(on)!.place.line
      s.hold = { id: on, off }
      const p = pathOf(s.place, off, z)
      const from = Math.min(kept[i], p.trunk)
      this.into(s, from, s.swap, p.all - from, SWIFT)
    })
    if (due.length) {
      makeRoom(this.tracks, new Set(due.map((s) => s.place.node.id)), t)
      this.seen.t = -1
    }
    let gone = false
    for (const [id, s] of this.tracks) {
      if (s.leaving && t >= s.swap) {
        gone = this.tracks.delete(id)
        this.seen.t = -1
      }
    }
    if (!this.moving(t)) {
      for (const s of this.tracks.values()) {
        Object.assign(s, {
          hold: undefined,
          slide: undefined,
          under: [],
          over: [],
          y: still(s.place.line)
        })
      }
      this.seen.t = -1
    }
    return due.length > 0 || gone
  }
  /** Where everything stands at t. `z.snap` puts a row on whole pixels of the screen. */
  frames(t: number, z: Sizes): Frame[] {
    const y = new Map([...this.stand(t)].map(([id, at]) => [id, z.snap(at)]))
    return framesOf(this.tracks, y, (s) => this.above(s), t, z, this.calm)
  }
}
