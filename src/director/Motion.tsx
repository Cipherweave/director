import { useEffect, useState, useRef } from 'react'
import { CircleDashed } from 'lucide-react'

export function Motion({ children }: { children: string }) {
  return (
    <span className="progressWords" role="status">
      <CircleDashed aria-hidden="true" />
      <span>{children}</span>
    </span>
  )
}
export function Opening() {
  return (
    <div className="welcome opening">
      <i aria-hidden="true">
        <b />
        <b />
        <b />
        <b />
      </i>
      <Motion>Opening Director</Motion>
    </div>
  )
}

export function Reply({ text, recent }: { text: string; recent: boolean }) {
  const [count, show] = useState(() => (recent ? 1 : Infinity))
  const el = useRef<HTMLSpanElement>(null)
  const words = text.match(/\S+\s*|\s+/g) ?? []
  const more = words.length > count
  useEffect(() => {
    if (!more) {
      return
    }
    if (document.documentElement.dataset.reduced === 'true') {
      show(Infinity)
      return
    }
    const timer = setInterval(
      () => show((n) => n + Math.max(1, Math.ceil((words.length - n) / 45))),
      32
    )
    return () => clearInterval(timer)
  }, [more, words.length])
  useEffect(() => {
    if (Number.isFinite(count)) {
      el.current?.scrollIntoView({
        block: 'nearest',
        behavior: document.documentElement.dataset.reduced === 'true' ? 'instant' : 'smooth'
      })
    }
  }, [count])
  return <span ref={el}>{more ? words.slice(0, count).join('') : text}</span>
}
