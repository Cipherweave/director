import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useRef, useState, useLayoutEffect, type CSSProperties } from 'react'
import type { View } from './shared'
import type { Limit } from '../shared/agent-map/resources'
import { Logo } from './Conversation'
const arc = 'M3.5 42A36.5 36.5 0 0 1 76.5 42',
  len = Math.PI * 36.5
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
  retry
}: {
  name: string
  value?: number
  extra?: string
  info?: string
  activity?: boolean
  history?: { at: number; v?: number }[]
  more?: string
  retry?: () => void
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
  const v = value ?? 0
  const bars = history?.slice(-Math.max(1, Math.floor((width + 2) / 5)) - 1)
  const scale = activity ? Math.max(1, ...(bars ?? []).map((p) => p.v ?? 0)) : 100
  const rate = bars?.at(-1)?.v
  const reading = activity && rate != null ? `${rate.toFixed(1)} MB/s read + write` : ''
  return (
    <div
      className="sys-t"
      role="group"
      title={[info, reading, more].filter(Boolean).join(' · ')}
      style={color(v >= 90 ? 'max' : v >= 75 ? 'hi' : 'ok')}
    >
      <div className="sys-g">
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
          <path className="fl" d={arc} strokeDasharray={`${(v / 100) * len} 999`} />
        </svg>
        <b>
          {value == null ? '…' : Math.round(v)}
          {value != null && <i>%</i>}
        </b>
      </div>
      <div className="sys-d">
        <p>
          <b>{name}</b>
          <em>{v >= 90 ? 'Almost full' : v >= 75 ? 'High' : ''}</em>
        </p>
        <p>
          <small>{value == null && retry ? <button onClick={retry}>Retry</button> : extra}</small>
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
