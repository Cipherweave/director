import { useLayoutEffect, useRef } from 'react'

/** The one loading mark of the app: a round track with a quarter arc, one turn in 0.9 s. */
export function Spinner({ label }: { label?: string }) {
  const el = useRef<HTMLSpanElement>(null)
  // Every spinner reads the page's own clock, so one that is drawn again goes on where it was.
  useLayoutEffect(() => {
    for (const a of el.current?.getAnimations?.() ?? []) a.startTime = 0
  }, [])
  return (
    <span
      ref={el}
      className="spinner"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2}>
        <circle cx={8} cy={8} r={7} opacity={0.22} />
        <circle
          cx={8}
          cy={8}
          r={7}
          pathLength={100}
          strokeDasharray="28 72"
          strokeLinecap="round"
        />
      </svg>
    </span>
  )
}
