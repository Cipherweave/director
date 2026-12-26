// The map and the checklist point at each other: hover or focus an item that is being worked on
// and the row of its agent lights up; hover or focus an agent and the items it works on light up.
// The link comes from the board (`by` on an item, `lights` on an agent), never from names.
import { useEffect, useRef, type RefObject } from 'react'
import type { AgentBoard } from '@/../../shared/agent-map/types'

const LIT = 'data-lit'
/** In view: inside every ancestor that clips it, which is what scrolls it out of sight. */
const within = (el: Element) => {
  const r = el.getBoundingClientRect()
  if (r.height < 1) return false
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowY)) continue
    const b = p.getBoundingClientRect()
    if (r.top < b.top - 2 || r.bottom > b.bottom + 2) return false
  }
  return r.top >= -2 && r.bottom <= innerHeight + 2
}
/** The map row that stands for `id`: its own, else the nearest visible one of its manager's team. */
function rowFor(root: HTMLElement, board: AgentBoard, id: string) {
  const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-row]'))
  const own = rows.find((r) => r.dataset.row === id)
  if (own && within(own)) return own
  const by = new Map(board.nodes.map((n) => [n.id, n]))
  const top = (x?: string) => {
    for (let n = x ? by.get(x) : undefined, i = 0; n && i < 16; i++) {
      if (!n.parent || n.parent === board.nodes[0]?.id) return n.parent ? n.id : undefined
      n = by.get(n.parent)
    }
    return undefined
  }
  const t = top(id)
  if (!t) return undefined
  const at = (own ?? rows.find((r) => r.dataset.row === t))?.getBoundingClientRect()
  if (!at) return undefined
  // Nearest to the eye: two helpers share a row, and the page keeps its rows in another order.
  let best: HTMLElement | undefined,
    gap = Infinity
  for (const r of rows) {
    if (top(r.dataset.row) !== t || !within(r)) continue
    const b = r.getBoundingClientRect(),
      d = Math.abs(b.top - at.top) * 9 + Math.abs(b.left - at.left) / 99
    if (d < gap) {
      gap = d
      best = r
    }
  }
  return best
}
/** The checklist element for an item: itself, or its section's heading when it is out of sight. */
function itemFor(root: HTMLElement, id: string) {
  const el = Array.from(root.querySelectorAll<HTMLElement>('[data-item]')).find(
    (e) => e.dataset.item === id
  )
  if (!el) return undefined
  const closed = !!el.closest('.am-fold[data-open="false"]')
  if (!closed && within(el)) return el
  return el.closest('.am-section')?.querySelector<HTMLElement>(':scope > .am-area') ?? undefined
}
function targets(root: HTMLElement, board: AgentBoard, from: HTMLElement) {
  const out: (HTMLElement | undefined)[] = []
  if (from.dataset.row) {
    const n = board.nodes.find((x) => x.id === from.dataset.row)
    for (const id of n?.lights ?? []) out.push(itemFor(root, id))
  } else if (from.dataset.item) {
    const c = board.areas.flatMap((a) => a.checks).find((x) => x.id === from.dataset.item)
    const by = (c as { by?: string } | undefined)?.by
    if (by) out.push(rowFor(root, board, by))
  }
  return out.filter((e): e is HTMLElement => !!e)
}
export function useLinks(ref: RefObject<HTMLElement | null>, board: AgentBoard) {
  const latest = useRef(board),
    again = useRef<() => void>(() => {})
  useEffect(() => {
    const root = ref.current
    if (!root) return
    let hover: HTMLElement | undefined, focus: HTMLElement | undefined
    const apply = () => {
      root.querySelectorAll('[' + LIT + ']').forEach((e) => e.removeAttribute(LIT))
      const from = hover ?? focus
      if (from && root.contains(from))
        for (const e of targets(root, latest.current, from)) e.setAttribute(LIT, '')
    }
    const source = (t: EventTarget | null) =>
      (t as Element | null)?.closest?.<HTMLElement>('[data-row],[data-item]') ?? undefined
    const over = (e: MouseEvent) => {
      const s = source(e.target)
      if (s !== hover) {
        hover = s
        apply()
      }
    }
    const leave = () => {
      hover = undefined
      apply()
    }
    const fin = (e: FocusEvent) => {
      const t = e.target as Element
      if (t.matches?.(':focus-visible')) {
        focus = source(t)
        apply()
      }
    }
    const fout = () => {
      focus = undefined
      apply()
    }
    again.current = apply
    root.addEventListener('mouseover', over)
    root.addEventListener('mouseleave', leave)
    root.addEventListener('focusin', fin)
    root.addEventListener('focusout', fout)
    root.addEventListener('scroll', apply, true)
    return () => {
      root.removeEventListener('mouseover', over)
      root.removeEventListener('mouseleave', leave)
      root.removeEventListener('focusin', fin)
      root.removeEventListener('focusout', fout)
      root.removeEventListener('scroll', apply, true)
      root.querySelectorAll('[' + LIT + ']').forEach((e) => e.removeAttribute(LIT))
    }
  }, [])
  // The board changes every moment: the lit rows are found again against the new one.
  latest.current = board
  useEffect(() => {
    again.current()
  })
}
