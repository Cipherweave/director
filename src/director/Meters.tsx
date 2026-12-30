import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  useRef,
  useState,
  useLayoutEffect,
  useCallback,
  useEffect,
  useId,
  type CSSProperties
} from 'react'
import { ChevronRight } from 'lucide-react'
import type { View } from './shared'
import type { Limit } from '../shared/agent-map/resources'
import { Logo } from './Conversation'
import type { Metric, Part } from '../shared/agent-map/shares'
import { arc, len, ShareArc } from './ShareArc'
import { SharePopover, useMeterShares } from './MeterShares'
function color(c: string) {
  return { '--c': `var(--${c})` } as CSSProperties
}
export function Gauge({
  name,
  value,
  extra = '',
  info,
  history,
  activity,
  more,
  retry,
  metric,
  computer
}: {
  name: string
  value?: number
  extra?: string
  info?: string
  activity?: boolean
  history?: { at: number; v?: number }[]
  more?: string
  retry?: () => void
  metric?: Metric
  computer?: string
}) {
  const svg = useRef<SVGSVGElement>(null)
  const [width, size] = useState(130)
  useLayoutEffect(() => {
    const el = svg.current
    if (!el) {
      return
    }
    const observer = new ResizeObserver(() => size(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const shares = useMeterShares(metric, computer)
  const ring = useRef<HTMLDivElement>(null)
  const id = useId()
  const keyboard = useRef(false)
  const close = useCallback(() => shares.expand(false), [shares.expand])
  useEffect(() => {
    if (!shares.open) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (document.getElementById(id)?.contains(document.activeElement)) ring.current?.focus()
      close()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [shares.open, close, id])
  useEffect(() => {
    if (!shares.active) return
    const outside = (event: PointerEvent) => {
      if (!ring.current?.contains(event.target as Node)) shares.tap(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [shares.active, shares.tap])
  const split = (shares.active || shares.open) && shares.parts.length > 0
  const display = split ? shares.percent : value
  const v = display ?? 0
  const hue = v >= 90 ? 'max' : v >= 75 ? 'hi' : 'ok'
  function press(part: Part, fromKeyboard = false) {
    if (part.kind !== 'director') return
    keyboard.current = fromKeyboard
    shares.expand(!shares.open)
  }
  const bars = history?.slice(-Math.max(1, Math.floor((width + 2) / 5)) - 1)
  const scale = activity ? Math.max(1, ...(bars ?? []).map((p) => p.v ?? 0)) : 100
  const rate = bars?.at(-1)?.v
  const reading = activity && rate != null ? `${rate.toFixed(1)} MB/s read + write` : ''
  return (
    <div
      className="sys-t"
      role="group"
      title={shares.active ? undefined : [info, reading, more].filter(Boolean).join(' · ')}
      style={color(hue)}
    >
      <div
        ref={ring}
        className="sys-g"
        tabIndex={metric ? 0 : undefined}
        role={metric ? 'button' : undefined}
        aria-label={
          metric
            ? `${name}, ${display == null ? 'reading unavailable' : `${Math.round(v)}% used`}. Resource breakdown`
            : undefined
        }
        aria-describedby={metric ? `${id}-detail` : undefined}
        aria-expanded={metric ? shares.open || shares.active : undefined}
        aria-controls={shares.open ? id : undefined}
        aria-description={
          shares.parts.length
            ? shares.director
              ? 'Use the arrow keys to read each share. Press Enter on Director to see its breakdown.'
              : 'Use the arrow keys to read each share.'
            : undefined
        }
        onPointerEnter={(event) => {
          if (metric && event.pointerType !== 'touch') shares.point(true)
        }}
        onPointerLeave={() => {
          shares.point(false)
          shares.mark(undefined)
        }}
        onPointerDown={(event) => {
          if (metric && event.pointerType === 'touch') shares.tap(true)
        }}
        onFocus={(event) => {
          if (metric && event.currentTarget.matches(':focus-visible')) shares.focus(true)
        }}
        onBlur={() => {
          shares.focus(false)
          shares.tap(false)
          shares.mark(undefined)
        }}
        onKeyDown={(event) => {
          if (!metric) return
          const parts = shares.parts
          const index = parts.findIndex((part) => part.key === shares.marked)
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
          if (step && parts.length) {
            event.preventDefault()
            shares.focus(true)
            shares.mark(
              parts[
                index < 0
                  ? step > 0
                    ? 0
                    : parts.length - 1
                  : (index + step + parts.length) % parts.length
              ].key
            )
          }
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            shares.focus(true)
            const part = shares.selected ?? shares.director
            if (part) press(part, true)
          }
          if (event.key === 'Escape' && !shares.open) {
            shares.focus(false)
            shares.tap(false)
            shares.mark(undefined)
          }
        }}
      >
        <svg viewBox="0 0 80 46" aria-hidden="true">
          {[
            [0, 75],
            [75, 90],
            [90, 100]
          ].map(([a, b]) => (
            <path
              key={a}
              d={arc}
              className="tr"
              strokeDasharray={`0 ${(a / 100) * len + (a ? 1 : 0)} ${((b - a) / 100) * len - (a ? 1 : 0) - (b < 100 ? 1 : 0)} 999`}
            />
          ))}
          {split ? (
            <ShareArc
              parts={shares.parts}
              active={shares.marked ?? (shares.open ? shares.director?.key : undefined)}
              mark={(part) => shares.mark(part?.key)}
              press={press}
            />
          ) : (
            <path className="fl" d={arc} strokeDasharray={`${(v / 100) * len} 999`} />
          )}
        </svg>
        <b>
          {display == null ? '…' : Math.round(v)}
          {display != null && <i>%</i>}
        </b>
      </div>
      {shares.open && (
        <SharePopover
          id={id}
          anchor={ring}
          part={shares.director}
          name={name.toLowerCase()}
          hue={hue}
          keyboard={keyboard.current}
          close={close}
        />
      )}
      <div className="sys-d">
        <p>
          <b>{name}</b>
          <em>{v >= 90 ? 'Almost full' : v >= 75 ? 'High' : ''}</em>
        </p>
        <p>
          <small
            id={`${id}-detail`}
            className="share-detail"
            data-detail={!!(shares.active && shares.detail)}
            aria-live="polite"
          >
            {shares.active && shares.detail ? (
              <>
                {shares.detail}
                {shares.selected?.kind === 'director' && (
                  <ChevronRight size={12} aria-hidden="true" />
                )}
              </>
            ) : value == null && retry ? (
              <button onClick={retry}>Retry</button>
            ) : (
              extra
            )}
          </small>
        </p>
        {bars ? (
          <svg
            ref={svg}
            className="sys-s"
            aria-label={activity ? reading || 'Disk activity unavailable' : undefined}
          >
            <g>
              {bars.map(({ v, at }, i) => {
                const h = Math.max(2, Math.round(((v ?? 0) / scale) * 24))
                return (
                  v != null && (
                    <rect
                      key={at}
                      x={width - 3 - (bars.length - 1 - i) * 5}
                      y={24 - h}
                      width={3}
                      height={h}
                      rx={1}
                      className={i === bars.length - 1 ? 'now' : ''}
                    >
                      <title>
                        {activity ? `${v.toFixed(1)} MB/s read + write` : `${Math.round(v)}%`} ·{' '}
                        {new Date(at).toLocaleTimeString()}
                      </title>
                    </rect>
                  )
                )
              })}
            </g>
          </svg>
        ) : (
          <small className="sys-more" title={more}>
            {more}
          </small>
        )}
      </div>
    </div>
  )
}
/** What is used of a limit, the way the programs' own usage screens say it. */
export const used = (left: number) => +Math.max(0, Math.min(100, 100 - left)).toFixed(1)
function when(time: number) {
  return new Date(time).toLocaleString(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit'
  })
}
export function Limits({ view, limits, now }: { view: View; limits: Limit[]; now: number }) {
  return (
    <div className="sys-l">
      {view.available.map((agent) => {
        const name = agent === 'claude' ? 'Claude' : 'OpenAI'
        const status = view.quotas?.[agent]
        const fresh = view.windowsLeft?.filter((l) => l.account === name) ?? []
        const latest = limits.filter((l) => l.account === name)
        const rows = (fresh[0]?.at ?? 0) >= (latest[0]?.at ?? 0) ? fresh : latest
        const time = rows[0]?.at
        // With numbers on the screen only a signed out program still needs a word.
        const note =
          rows.length && !status?.error?.startsWith('Sign in') ? undefined : status?.error
        const minutes = time ? Math.max(0, Math.floor((now - time) / 60000)) : 0
        return (
          <div key={name} aria-busy={!!status?.busy}>
            <Tooltip>
              <TooltipTrigger asChild>
                <div tabIndex={0} className="sys-p">
                  <Logo name={agent} />
                  <b>{name}</b>
                </div>
              </TooltipTrigger>
              <TooltipContent side="top" collisionPadding={12}>
                {time
                  ? `As of ${minutes ? `${minutes} min ago` : 'just now'}`
                  : (note ?? 'Reading limits')}
              </TooltipContent>
            </Tooltip>
            {note && <small className="report">{note}</small>}
            {!rows.length && !note && (
              <div aria-label="Reading limits" role="status">
                <div className="sys-m placeholderBar" />
                <div className="sys-m placeholderBar" />
              </div>
            )}
            {rows.map((l, i) => (
              <div className="sys-r" key={l.window}>
                <p>
                  <span>{l.window}</span>
                  <span>
                    <b>{used(l.left)}% used</b> ·{' '}
                    <span>
                      {l.resetLabel || l.reset
                        ? `resets ${l.resetLabel || when(l.reset!)}`
                        : 'reset unknown'}
                    </span>
                  </span>
                </p>
                <div className="sys-m">
                  <i
                    style={{
                      // The bar fills as the limit is used: calm, amber from 75%, red from 90%.
                      width: `${100 - l.left}%`,
                      ...color(
                        l.stale
                          ? 'muted-foreground'
                          : 100 - l.left >= 90
                            ? 'max'
                            : 100 - l.left >= 75
                              ? 'hi'
                              : 'ok'
                      )
                    }}
                  />
                </div>
                {!!l.out && <em>Out by {when(l.out)}</em>}
                {l.stale && (
                  <small>
                    {l.at ? `${Math.max(0, Math.floor((now - l.at) / 60000))} min old` : 'Stale'}
                    {status?.failed && i === rows.findIndex((r) => r.stale)
                      ? ' · Could not refresh, trying again'
                      : ''}
                  </small>
                )}
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
