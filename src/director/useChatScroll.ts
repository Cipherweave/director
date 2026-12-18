import { useEffect, useRef } from 'react'
import type { Chat } from './shared'
export function useChatScroll(node?: Chat, planReady?: boolean) {
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const tail = node?.messages.at(-1)?.text
  useEffect(() => {
    const el = list.current
    if (!el) {
      return
    }
    follow.current = true
    const track = () => {
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    }
    const observer = new ResizeObserver(() => {
      if (follow.current) {
        el.scrollTop = el.scrollHeight
      }
    })
    observer.observe(el)
    const details = (e: Event) => {
      if (e.target instanceof HTMLDetailsElement && e.target.open) {
        e.target.scrollIntoView({ block: 'nearest' })
        if (e.target.closest('.speed-card:last-child')) {
          follow.current = true
          observer.observe(e.target)
          el.scrollTop = el.scrollHeight
        }
      }
    }
    el.addEventListener('toggle', details, true)
    el.addEventListener('scrollend', track)
    return () => {
      observer.disconnect()
      el.removeEventListener('toggle', details, true)
      el.removeEventListener('scrollend', track)
    }
  }, [node?.id])
  useEffect(() => {
    follow.current = true
    const el = list.current
    if (el) {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: document.documentElement.dataset.reduced === 'true' ? 'instant' : 'smooth'
      })
    }
  }, [
    node?.id,
    node?.session,
    node?.messages.length,
    tail,
    node?.outgoing?.text,
    node?.outgoing?.failed,
    node?.pending,
    planReady
  ])
  return list
}
