// The small panel beside a row: what it does, for whom, since when. Opens after a short rest on
// a row, follows the pointer from row to row without closing, and never covers the row itself.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentNode } from '@/../../shared/agent-map/types'
import { called } from '@/../../shared/agent-map/names'
import { duration, rowMark, rowTime, stepWords } from '@/../../shared/agent-map/layers'

export type Over = {
  id?: string
  enter: (id: string, row: HTMLElement) => void
  leave: () => void
  press: (id: string) => void
}
const REST = 450,
  GRACE = 180
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** One plain sentence: an agent's own step words. A task's name already is its sentence. */
function says(n: AgentNode) {
  const mark = rowMark(n),
    line = (n.line ?? '').trim()
  if (n.state === 'Waiting') return n.waitsFor ?? 'Queued.'
  if (mark === 'paused') return n.waitsFor ?? 'Paused.'
  if (mark === 'done') return 'Finished.'
  if (mark === 'asks') return 'Waiting for your answer.'
  if (mark === 'failed') return line || 'Stopped with a problem.'
  const step = stepWords(n)
  if (step) return step.line + '.'
  if (mark === 'idle') return n.item ? 'Idle, its item is still open.' : 'Idle.'
  return line && !/^(?:Working|Ready)$/.test(line) ? line : 'Thinking.'
}
export function useHover(nodes: AgentNode[], now: number): { over: Over; panel: ReactNode } {
  const [at, put] = useState<{ id: string; row: HTMLElement } | null>(null)
  const [command, show] = useState<string>()
  const open = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  open.current = !!at
  const close = useCallback(() => {
    clearTimeout(timer.current)
    put(null)
    show(undefined)
  }, [])
  const enter = (id: string, row: HTMLElement) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(
      () => {
        put((old) => {
          if (old?.id !== id) show(undefined)
          return { id, row }
        })
      },
      open.current ? 60 : REST
    )
  }
  const leave = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(close, GRACE)
  }
  const stay = () => clearTimeout(timer.current)
  const press = (id: string) => show((old) => (old === id ? undefined : id))
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (!at) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    const away = () => close()
    addEventListener('keydown', key, true)
    addEventListener('scroll', away, true)
    addEventListener('resize', away)
    addEventListener('blur', away)
    return () => {
      removeEventListener('keydown', key, true)
      removeEventListener('scroll', away, true)
      removeEventListener('resize', away)
      removeEventListener('blur', away)
    }
  }, [!!at])
  const n = at && nodes.find((x) => x.id === at.id)
  useEffect(() => {
    if (at && !n) close()
  }, [!!at, !n])
  const above = n?.parent ? nodes.find((x) => x.id === n.parent) : undefined,
    by = above && called(above)
  return {
    over: { id: n ? at!.id : undefined, enter, leave, press },
    panel: n ? (
      <Panel
        key="hover"
        row={at!.row}
        size={[n.id, command === n.id, !!n.output, n.item].join()}
        stay={stay}
        leave={leave}
      >
        <strong>{called(n)}</strong>
        {n.label && (
          <p>
            <span>Started as</span>
            {n.name}
          </p>
        )}
        {n.agent !== 'task' && <p>{says(n)}</p>}
        {n.item && (
          <p>
            <span>On the checklist</span>
            {n.item}
          </p>
        )}
        {n.agent === 'task' && n.output && (
          <p>
            <span>Last output</span>
            {n.output}
          </p>
        )}
        <p className="map-hover-by">
          {[
            n.agent !== 'task' && n.model,
            (by ? 'Started by ' + by : 'Started by you') + (n.start ? ' at ' + clock(n.start) : ''),
            rowTime(n, now) >= 1000
              ? (n.agent === 'task' ? 'running ' : 'worked ') + duration(rowTime(n, now))
              : ''
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {n.agent === 'task' &&
          n.command &&
          (command === n.id ? (
            <pre>{n.command}</pre>
          ) : (
            <button type="button" className="map-act" onClick={() => press(n.id)}>
              Show command
            </button>
          ))}
      </Panel>
    ) : null
  }
}
function Panel({
  row,
  size,
  stay,
  leave,
  children
}: {
  row: HTMLElement
  size: string
  stay: () => void
  leave: () => void
  children: ReactNode
}) {
  const el = useRef<HTMLDivElement>(null)
  const [at, put] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const b = el.current!,
      z = Number(getComputedStyle(b).zoom) || 1,
      r = row.getBoundingClientRect(),
      w = b.offsetWidth * z,
      h = b.offsetHeight * z,
      gap = 8
    const right = r.right + gap + w <= innerWidth - 8,
      left = r.left - gap - w >= 8
    // To the right of the row, away from the chat; left only when the right has no room.
    // Where neither side has the room, under or over it.
    const x = right
      ? r.right + gap
      : left
        ? r.left - gap - w
        : Math.max(8, Math.min(r.left + 40, innerWidth - w - 8))
    const beside = left || right,
      below = r.bottom + 4 + h <= innerHeight - 8
    const y = beside
      ? Math.max(8, Math.min(r.top, innerHeight - h - 8))
      : below
        ? r.bottom + 4
        : Math.max(8, r.top - 4 - h)
    put({ left: x / z, top: y / z })
  }, [row, size])
  return createPortal(
    <div
      ref={el}
      id="map-hover"
      className="map-hover"
      role="tooltip"
      onMouseEnter={stay}
      onMouseLeave={leave}
      style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? 'visible' : 'hidden' }}
    >
      {children}
    </div>,
    document.body
  )
}
