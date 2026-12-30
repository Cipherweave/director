import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Metric, Part, Shares } from '../shared/agent-map/shares'
import { command } from './client'
import { sharePoller, type ShareReading } from './share-poll'
import { arc, ordered, partAmount, partPercent, partSize, ShareArc } from './ShareArc'

const poll = sharePoller()
const unavailable = 'Breakdown unavailable'

export function useMeterShares(metric?: Metric, computer?: string) {
  const [pointed, point] = useState(false)
  const [focused, focus] = useState(false)
  const [tapped, tap] = useState(false)
  const [open, expand] = useState(false)
  const [marked, mark] = useState<string>()
  const [reading, show] = useState<ShareReading>()
  const active = pointed || focused || tapped
  const listening = active || open
  useEffect(() => {
    if (!metric || !listening) return
    let stop: (() => void) | undefined
    function schedule() {
      stop?.()
      if (!document.hidden && metric) {
        stop = poll(metric, (text) => command<Shares>({ action: 'breakdown', text }), show)
      }
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      stop?.()
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [metric, listening, computer])
  useEffect(() => {
    if (!listening) show(undefined)
  }, [listening])
  const parts = ordered(reading?.parts ?? [])
  const selected = parts.find((part) => part.key === marked)
  const director = parts.find((part) => part.kind === 'director')
  const detail = selected
    ? `${selected.name} · ${partAmount(selected)}`
    : !reading
      ? 'Reading…'
      : !parts.length
        ? (reading.note ?? unavailable)
        : undefined
  return {
    active,
    open,
    expand,
    point,
    focus,
    tap,
    mark,
    marked,
    parts,
    selected,
    director,
    detail,
    percent: reading?.percent
  }
}

export function SharePopover({
  id,
  anchor,
  part,
  name,
  hue,
  keyboard,
  close
}: {
  id: string
  anchor: RefObject<HTMLDivElement | null>
  part?: Part
  name: string
  hue: string
  keyboard: boolean
  close: () => void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const title = useId()
  const [marked, mark] = useState<string>()
  const parts = ordered(part?.parts ?? [])
  // Here the whole half circle is Director's own share, so that small ones can be told apart.
  const sum = parts.reduce((total, item) => total + item.percent, 0)
  const whole = parts.map((item) => ({ ...item, percent: sum ? (100 * item.percent) / sum : 0 }))
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    function place() {
      // Beside the whole meter: its name stays readable.
      const meter = anchor.current?.closest('.sys-t') ?? anchor.current
      const rect = meter?.getBoundingClientRect()
      if (!rect || !element) return
      const width = element.offsetWidth
      const height = element.offsetHeight
      element.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`
      element.style.top = `${Math.max(8, Math.min(rect.bottom + 6, innerHeight - height - 8))}px`
      if (rect.bottom + 6 + height > innerHeight && rect.top - height - 6 >= 8) {
        element.style.top = `${rect.top - height - 6}px`
      }
    }
    place()
    if (keyboard) element.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(element)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor, keyboard])
  useEffect(() => {
    function outside(event: PointerEvent) {
      const target = event.target as Node
      if (!dialog.current?.contains(target) && !anchor.current?.contains(target)) close()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [anchor, close])
  return createPortal(
    <div
      id={id}
      ref={dialog}
      className="share-popover"
      role="dialog"
      tabIndex={-1}
      aria-labelledby={title}
      style={{ '--c': `var(--${hue})` } as React.CSSProperties}
    >
      <p className="share-title">
        <b id={title}>{part?.name ?? 'Director'}</b>
        {part?.bytes != null && (
          <small>
            {partPercent(part.percent)} of {name}
          </small>
        )}
      </p>
      {parts.length ? (
        <>
          <div className="sys-g share-inner">
            <svg viewBox="0 0 80 46" aria-hidden="true">
              <path className="tr" d={arc} />
              <ShareArc parts={whole} active={marked} mark={(next) => mark(next?.key)} scale={2} />
            </svg>
            <b>{partSize(part!)}</b>
          </div>
          <ul>
            {parts.map((item) => (
              <li
                key={item.key}
                data-mark={marked === item.key}
                onPointerEnter={() => mark(item.key)}
                onPointerLeave={() => mark(undefined)}
                onFocus={() => mark(item.key)}
                onBlur={() => mark(undefined)}
                tabIndex={0}
              >
                <span>{item.name}</span>
                <span>{partSize(item)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>{part?.note ?? unavailable}</p>
      )}
    </div>,
    document.body
  )
}
