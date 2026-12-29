import { useLayoutEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import type { ItemMark, MapCheck } from '@/../../shared/agent-map/types'
import { itemWords } from '@/../../shared/agent-map/layers'
import { Spinner } from './Spinner'
import { picked } from './press'

export type RowFacts = {
  now: string
  last?: MapCheck['last']
  /** When the manager's line was written, once something happened after it. */
  old?: number
}
const clock = (at: number) => {
  const d = new Date(at)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}
/** What the app itself sees of a row, beside what its manager wrote. */
export function Facts({ facts }: { facts?: RowFacts }) {
  if (!facts) {
    return null
  }
  const { now, last, old } = facts
  return (
    <span className="am-facts">
      {now && <span data-fact="now">Works now: {now}</span>}
      {last && (
        <span data-fact="last">
          {last.who} {last.what} {last.what === 'started' || last.what === 'came back' ? '' : 'at '}
          {clock(last.at)}
        </span>
      )}
      {!!old && <span data-fact="old">Line not updated since {clock(old)}</span>}
    </span>
  )
}
export type TaskItem = MapCheck & {
  mark?: ItemMark
  checker?: string
  stopped?: string
  waitsIn?: string
  facts?: RowFacts
  when?: string
  isNew?: boolean
  filing?: boolean
  filed?: boolean
  detail?: {
    agent?: string
    meta?: string
    what?: string
    done?: string
    now?: string
    at?: string
  }
}

export function Mark({ state, item }: { state: ItemMark; item: MapCheck }) {
  return (
    <span
      className="am-box"
      data-mark={state}
      role="img"
      title={itemWords(state, item)}
      aria-label={itemWords(state, item)}
    >
      {state === 'doing' ? (
        <Spinner />
      ) : (
        <span
          key={state}
          className="am-chk"
          data-failed={state === 'failed'}
          data-started={state === 'started'}
          data-ready={state === 'ready' || state === 'update'}
          data-asks={state === 'asks'}
          data-done={state === 'done'}
        >
          {state === 'done' ? (
            <Check strokeWidth={2.5} />
          ) : state === 'failed' ? (
            <X strokeWidth={2.5} />
          ) : (
            state === 'asks' && '?'
          )}
        </span>
      )}
    </span>
  )
}
export function Task({
  item,
  state,
  open,
  onOpen,
  leaving = false,
  hint
}: {
  hint?: string
  item: TaskItem
  state: ItemMark
  open: boolean
  onOpen: (item: TaskItem, x: number, y: number) => void
  leaving?: boolean
}) {
  const [initial] = useState(state)
  const el = useRef<HTMLDivElement>(null)
  // A new item slides in; a new or changed one carries a soft highlight that fades.
  const shown = useRef('')
  useLayoutEffect(() => {
    const b = el.current,
      fresh = !shown.current && Date.now() - (item.created ?? 0) < 2500,
      changed = !!shown.current && shown.current !== state
    shown.current = state
    if (!b || (!fresh && !changed)) {
      return
    }
    const calm =
      document.documentElement.dataset.reduced === 'true' ||
      matchMedia('(prefers-reduced-motion:reduce)').matches
    if (fresh && !calm) {
      b.animate(
        [
          { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', minHeight: '0px' },
          { height: `${b.offsetHeight}px`, opacity: 1 }
        ],
        { duration: 200, easing: 'cubic-bezier(.2,0,0,1)' }
      )
    }
    // The same shape as the hover, so the two never show as two tones.
    b.animate([{ opacity: 0.16 }, { opacity: 0.16, offset: 0.25 }, {}], {
      duration: 2000,
      easing: 'ease-out',
      pseudoElement: '::before'
    })
    b.dataset.flash = String(Date.now())
    const list = b.closest<HTMLElement>('.am-list')
    if (fresh && list && Date.now() - Number(list.dataset.touched ?? 0) > 3000) {
      b.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' })
    }
  }, [state, item.created])
  useLayoutEffect(() => {
    if (!leaving || !el.current || matchMedia('(prefers-reduced-motion:reduce)').matches) {
      return
    }
    const h = `${el.current.offsetHeight}px`,
      a = el.current.animate(
        [
          { height: h, opacity: 1 },
          { height: h, opacity: 0, offset: 0.45 },
          { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', minHeight: '0px' }
        ],
        { duration: 460, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' }
      )
    return () => a.cancel()
  }, [leaving])
  return (
    <div
      ref={el}
      role="button"
      tabIndex={0}
      className={`am-task${initial !== 'done' && state === 'done' ? ' am-just' : ''}`}
      data-state={state}
      data-item={item.id}
      title={hint ?? item.text}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(e) => {
        if (picked(e)) {
          return
        }
        onOpen(item, e.clientX, e.clientY)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') {
          return
        }
        e.preventDefault()
        const b = e.currentTarget.getBoundingClientRect()
        onOpen(item, b.left + 40, b.bottom)
      }}
    >
      <Mark state={state} item={item} />
      <span className="am-words">
        <span className="am-text">{item.text}</span>
        {state !== 'done' && <Facts facts={item.facts} />}
      </span>
      {item.isNew && <span className="am-new-tag">New</span>}
    </div>
  )
}
