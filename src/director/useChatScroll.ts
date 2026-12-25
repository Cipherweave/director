import { command, report } from './client'
import { useEffect, useLayoutEffect, useState, useRef } from 'react'
import type { Chat, HistoryPage } from './shared'
import type { useSubPage } from './useSubPage'
import { followEnd, type Follow } from './follow'
import { shown } from './writer'
export function useChatScroll(
  run: string,
  node?: Chat,
  planReady?: boolean,
  sub?: ReturnType<typeof useSubPage>
) {
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef<Follow>(undefined)
  /** The person is further up: with something new below, or not. */
  const [away, setAway] = useState<'read' | 'new'>()
  const [earlier, setEarlier] = useState<Chat['messages']>([])
  const anchor = useRef<number | undefined>(undefined)
  const id = node?.id
  useLayoutEffect(() => {
    const el = list.current
    if (!el) {
      return
    }
    setAway(undefined)
    const own = followEnd(el, (up) => setAway(up ? 'read' : undefined))
    follow.current = own
    // A card that opens at the very end belongs to the end.
    const card = new ResizeObserver(() => own.end())
    const opened = (e: Event) => {
      if (e.target instanceof HTMLDetailsElement && e.target.open) {
        if (e.target.closest('article > .part:last-child > .speed-card:last-child')) {
          card.observe(e.target)
          own.resume()
        } else {
          e.target.scrollIntoView({ block: 'nearest' })
        }
      }
    }
    el.addEventListener('toggle', opened, true)
    return () => {
      own.stop()
      card.disconnect()
      el.removeEventListener('toggle', opened, true)
    }
  }, [node?.id])
  const session = node?.history?.session === node?.conversation ? node?.history?.session : undefined
  useLayoutEffect(() => {
    const el = list.current
    setEarlier([])
    anchor.current = undefined
    if (!session || !el) {
      return
    }
    let active = true
    let busy = false
    let before: number | undefined
    async function load() {
      if (busy || before === 0 || !el) {
        return
      }
      busy = true
      try {
        const page = await command<HistoryPage>({ action: 'history', run, id, before })
        if (!active) {
          return
        }
        anchor.current =
          before == null && follow.current?.follows() ? 0 : el.scrollHeight - el.scrollTop
        before = page.before
        setEarlier((previous) => [...page.messages, ...previous])
      } catch (e) {
        if (active) {
          report(e)
        }
      } finally {
        busy = false
      }
    }
    const older = () => {
      if (el.scrollTop < 48 && before) {
        void load()
      }
    }
    void load()
    el.addEventListener('scroll', older)
    return () => {
      active = false
      el.removeEventListener('scroll', older)
    }
  }, [run, id, session])
  useLayoutEffect(() => {
    const el = list.current
    if (el && anchor.current != null) {
      el.scrollTop = el.scrollHeight - anchor.current
      anchor.current = undefined
    }
  }, [earlier, sub?.start])
  const page = useRef(sub)
  page.current = sub
  const readable = sub?.start != null
  const fills = useRef(0)
  useLayoutEffect(() => {
    const el = list.current
    fills.current = 0
    if (!el || !readable) {
      return
    }
    el.scrollTop = el.scrollHeight
    const top = () => {
      if (el.scrollTop < 48) {
        void page.current?.older(() => {
          anchor.current = el.scrollHeight - el.scrollTop
        })
      }
    }
    el.addEventListener('scroll', top)
    return () => el.removeEventListener('scroll', top)
  }, [id, readable])
  useEffect(() => {
    // Folded steps may leave the page short: nothing to scroll, so the part before comes by itself.
    const el = list.current
    if (el && sub?.start && el.scrollHeight <= el.clientHeight + 48 && fills.current++ < 10) {
      void page.current?.older(() => {
        anchor.current = 0
      })
    }
  }, [id, sub?.start])
  // Only what Chat shows counts as new: words of other agents are not there (writer.ts).
  const visible = (node?.messages ?? []).filter((m) => shown(m, node!.name))
  const count = `${visible.length} ${visible.at(-1)?.text ?? ''} ${sub?.grown ?? ''}`
  const seen = useRef({ id: node?.id, count })
  useEffect(() => {
    const fresh = seen.current.id === node?.id && seen.current.count !== count
    seen.current = { id: node?.id, count }
    if (fresh) {
      setAway((now) => now && 'new')
    }
    follow.current?.end(document.documentElement.dataset.reduced !== 'true')
  }, [
    node?.id,
    node?.session,
    session,
    count,
    node?.outgoing?.text,
    node?.outgoing?.failed,
    node?.pending,
    planReady
  ])
  return { list, earlier, away, toEnd: () => follow.current?.resume() }
}
