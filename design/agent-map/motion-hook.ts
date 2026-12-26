// Draws the movement of the map (src/shared/agent-map/motion.ts): one clock for all rows and lines, so
// every frame is one picture. At rest nothing runs and every value on the page is the one React wrote.
import { useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { AgentNode } from '@/../../shared/agent-map/types'
import { Motion, type Place } from '@/../../shared/agent-map/motion'
import { cuts, type Sizes } from '@/../../shared/agent-map/motion-path'

type Spot = Place<AgentNode>
const PIECES = ['over', 'turn', 'bend'] as const
/** The lengths of rows.css and branches.css, on whole pixels of the screen as there. */
function sizes(px: number): Sizes {
  const round = (n: number) => Math.round(n / px + 1e-6) * px,
    row = 2 * round(17)
  return {
    row,
    step: round(22),
    turn: round(8),
    snap: (y) => (Math.round((y * row) / px) * px) / row
  }
}
const calm = () => {
  const set = document.documentElement.dataset.reduced
  return set ? set === 'true' : matchMedia('(prefers-reduced-motion: reduce)').matches
}
export function useMotion(
  list: RefObject<HTMLElement | null>,
  cells: Spot[],
  rows: number,
  px: number,
  ready: boolean
) {
  const motion = useRef<Motion<AgentNode>>(null),
    clock = useRef({ t: 0, frame: 0 })
  const [, again] = useReducer((x: number) => x + 1, 0)
  motion.current ??= new Motion()
  const m = motion.current,
    z = sizes(px),
    latest = useRef(z)
  latest.current = z
  const shown = m.places(cells)
  const draw = () => {
    const el = list.current
    if (!el) return
    const c = clock.current,
      z = latest.current,
      on = m.moving(c.t),
      by = new Map(
        Array.from(el.children, (e) => [(e as HTMLElement).dataset.cell!, e as HTMLElement])
      )
    el.style.setProperty('--rows', String(z.snap(m.rows(c.t))))
    for (const f of m.frames(c.t, z)) {
      const row = by.get(f.id)
      if (!row) continue
      row.style.setProperty('--at', String(f.at))
      row.style.translate = f.dx ? `${f.dx}px` : ''
      if (f.show < 1) row.style.setProperty('--show', f.show.toFixed(3))
      else row.style.removeProperty('--show')
      const line = row.querySelector<HTMLElement>(':scope > .map-branch'),
        place = m.place(f.id)
      if (!line || !place) continue
      line.dataset.kind = f.kind
      line.style.setProperty('--up', String(f.up))
      // A line that reaches across to a row sliding over gets shorter with it, its corners too.
      line.style.setProperty('--apart', (f.across ?? place.apart) + 'px')
      const short = f.across !== undefined && f.across < 2 * z.turn,
        end = line.querySelector<HTMLElement>('.map-bend')
      if (short) line.style.setProperty('--turn', f.across! / 2 + 'px')
      else line.style.removeProperty('--turn')
      // The corner into its own mark stays round.
      if (short) end?.style.setProperty('border-bottom-left-radius', z.turn + 'px', 'important')
      else end?.style.removeProperty('border-bottom-left-radius')
      line.dataset.calm = String(on && f.drawn === undefined && f.show < 1)
      const cut =
        f.drawn === undefined
          ? undefined
          : cuts(place, f.kind === 'across' ? f.up + 1 : f.up, f.drawn, z)
      for (const p of PIECES) {
        const i = line.querySelector<HTMLElement>('.map-' + p)
        if (i) i.style.clipPath = cut?.[p] ?? ''
      }
    }
  }
  useLayoutEffect(() => {
    const c = clock.current
    const held = m.plan(cells, rows, c.t, z, { calm: calm(), now: !ready || document.hidden })
    draw()
    if (held) again()
    if (!m.moving(c.t)) {
      if (!shown.rest && m.places(cells).rest) again()
      return
    }
    if (c.frame) return
    let last: number | undefined
    const tick = (now: number) => {
      // A slow frame makes the movement a little longer, never jump.
      c.t += last === undefined ? 0 : Math.min(now - last, 34)
      last = now
      const anew = m.step(c.t, latest.current),
        more = m.moving(c.t)
      draw()
      if (anew || !more) flushSync(again)
      c.frame = more || m.moving(c.t) ? requestAnimationFrame(tick) : 0
    }
    c.frame = requestAnimationFrame(tick)
  })
  useLayoutEffect(
    () => () => {
      cancelAnimationFrame(clock.current.frame)
      clock.current.frame = 0
    },
    []
  )
  return shown
}
