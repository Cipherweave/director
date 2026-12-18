import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { useState, useRef, useLayoutEffect } from 'react'
import { Button } from '@/components/ui/button'
import type { Resources, Usage, Limit } from '../../../../shared/agent-map/resources'
export { gb, free, countText, Tile, Limits, type Point }
function gb(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
function free(u?: Usage) {
  return u ? `${gb(u.free)} free of ${gb(u.total)}` : 'Not available'
}
function color(p: number) {
  return p >= 90
    ? 'var(--destructive)'
    : p >= 75
      ? 'var(--status-warning-text)'
      : 'var(--status-success)'
}
function countText(p: number) {
  return `${Math.round(p)}%`
}
function Count({ value }: { value: number }) {
  const span = useRef<HTMLSpanElement>(null)
  const previous = useRef(value)
  useLayoutEffect(() => {
    const el = span.current
    if (!el) {
      return
    }
    const from = previous.current
    const start = performance.now()
    let frame = 0
    const animate = (now: number) => {
      const f = Math.min(1, (now - start) / 520)
      previous.current = from + (value - from) * (1 - (1 - f) ** 3)
      el.textContent = countText(previous.current)
      if (f < 1) {
        frame = requestAnimationFrame(animate)
      }
    }
    animate(matchMedia('(prefers-reduced-motion: reduce)').matches ? start + 520 : start)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return <span ref={span} />
}
type Point = { at: number; cpu?: number; gpu?: number; memory?: number }
function Tile({
  title,
  value,
  history,
  metric,
  info,
  extra,
  retry,
  miss
}: {
  title: string
  value?: number
  history: Point[]
  metric?: keyof Point
  info?: string
  extra?: string
  miss?: number
  retry: () => void
}) {
  const [hover, set] = useState<number>()
  const active = history.find((p) => p.at === hover)
  const status =
    value == null
      ? (miss ?? 3) < 3
        ? 'Reading…'
        : 'Not available'
      : value >= 90
        ? 'Almost full'
        : value >= 75
          ? 'High'
          : ''
  const label = `${title} ${value == null ? '' : countText(value)} ${status} ${info ?? ''}`
  return (
    <div
      className="am-gauge"
      role="group"
      tabIndex={0}
      aria-label={label}
      style={{ color: value == null ? 'var(--muted-foreground)' : color(value) }}
    >
      <div className="am-dial" aria-hidden="true">
        <svg viewBox="0 0 64 34" fill="none" strokeWidth="5" strokeLinecap="round">
          <path stroke="var(--border)" d="M3 31 A29 28 0 0 1 61 31" />
          {value != null && value > 0 && (
            <path
              pathLength="100"
              stroke="currentColor"
              strokeDasharray="100"
              strokeDashoffset={100 - value}
              d="M3 31 A29 28 0 0 1 61 31"
            />
          )}
        </svg>
        {value != null && <Count value={value} />}
      </div>
      <div className="am-metric">
        <div>
          <b>{title}</b>
          {value != null && (miss ?? 0) >= 3 && (
            <Button variant="ghost" size="sm" onClick={retry}>
              Retry
            </Button>
          )}{' '}
          <em>{status}</em>
        </div>
        {metric && extra && <small>{extra}</small>}
        {value == null ? (
          (miss ?? 3) < 3 ? null : (
            <Button variant="ghost" size="sm" onClick={retry}>
              Retry
            </Button>
          )
        ) : metric ? (
          <div className="am-bars" onMouseLeave={() => set(undefined)}>
            {history.map((p) => (
              <i
                key={p.at}
                onMouseEnter={() => set(p.at)}
                style={{
                  height: p[metric] == null ? 0 : Math.max(1, (24 * (p[metric] ?? 0)) / 100)
                }}
              />
            ))}
          </div>
        ) : (
          <small>{extra}</small>
        )}
      </div>
      <div className="am-reading">
        {metric && active
          ? `${countText(active[metric] ?? 0)} · ${Math.round(
              ((history.at(-1)?.at ?? 0) - active.at) / 1000
            )}s ago`
          : (info ?? label)}
      </div>
    </div>
  )
}
function when(time: number) {
  return new Date(time).toLocaleString(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit'
  })
}
function Limits({ limits, now }: { limits: Limit[]; now: number }) {
  const groups = new Map<string, Limit[]>()
  for (const l of limits) {
    groups.set(l.account, [...(groups.get(l.account) ?? []), l])
  }
  return (
    <div className="am-quotas">
      {!groups.size && <small>Shown after the first agent runs</small>}
      {[...groups].map(([name, rows]) => (
        <section key={name}>
          <strong>
            {name.startsWith('Claude') ? (
              <ClaudeIcon size={15} />
            ) : name.startsWith('OpenAI') ? (
              <OpenAIIcon size={15} />
            ) : null}
            {name}
          </strong>
          {rows.map((l) => (
            <div key={l.window}>
              <div>
                {l.window}{' '}
                <span>
                  <b>{+l.left.toFixed(1)}% left</b>
                </span>
              </div>
              <div className="am-track">
                <div
                  style={{
                    width: `${l.left}%`,
                    background: l.stale ? 'var(--muted-foreground)' : color(100 - l.left)
                  }}
                />
              </div>
              <small>
                {l.resetLabel || l.reset
                  ? `Resets ${l.resetLabel || when(l.reset!)}`
                  : 'Reset unknown'}
                {l.out && <em> · out by {when(l.out)}</em>}
                {l.stale &&
                  ` · ${
                    l.at ? `${Math.max(0, Math.floor((now - l.at) / 60000))} min old` : 'Stale'
                  }`}
              </small>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}

export function gain(a: Resources, b: Resources) {
  const values: string[] = []
  for (const k of ['memory', 'disk'] as const) {
    const x = a[k],
      y = b[k]
    if (x && y && x.total === y.total) {
      const delta = y.free - x.free
      values.push(`${gb(Math.abs(delta)) + (delta < 0 ? ' less' : ' more')} ${k} free`)
    }
  }
  if (a.cpu != null && b.cpu != null) {
    values.push(`CPU ${countText(a.cpu)} to ${countText(b.cpu)}`)
  }
  return values.join(' · ') || 'No comparable readings'
}
