// A sub agent's page: read from its own transcript, growing while it works, older parts on scroll.
import { useEffect, useMemo, useRef, useState } from 'react'
import { command } from './client'
import type { Chat, SubPage } from './shared'
import { joined, knownTurns } from './sub-turns'

const EVERY = 1000
/** After its end the last lines may still be on their way into the file. */
const LATE = 10

export function useSubPage(run: string, node: Chat, parent: string) {
  const id = node.helper === 'Provider' ? node.id : undefined
  const working = node.state === 'Working'
  const [page, show] = useState<SubPage & { id: string }>()
  const latest = useRef(page)
  const busy = useRef<string>(undefined)
  const back = useRef(false)
  const mine = page?.id === id ? page : undefined
  useEffect(() => {
    if (!id) {
      return
    }
    let late = 0
    let active = true
    async function read() {
      if (!id || !active || busy.current === id) {
        return
      }
      busy.current = id
      const old = latest.current?.id === id ? latest.current : undefined
      const next = await command<SubPage>({
        action: 'history',
        run,
        id,
        after: old?.after
      }).catch(() => undefined)
      if (busy.current === id) {
        busy.current = undefined
      }
      if (!active || next?.after == null || next.after === old?.after) {
        return
      }
      const now = latest.current?.id === id ? latest.current : undefined
      latest.current = now
        ? { ...now, after: next.after, parts: [...now.parts, ...next.parts] }
        : { ...next, id }
      show(latest.current)
    }
    void read()
    const timer = setInterval(() => {
      if (!working && ++late > LATE) {
        clearInterval(timer)
        return
      }
      void read()
    }, EVERY)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [run, id, working])
  /** Puts the part before the first one shown in front; `adding` is called just before. */
  async function older(adding: () => void) {
    const old = latest.current
    if (!id || old?.id !== id || !old.before || back.current) {
      return
    }
    back.current = true
    const next = await command<SubPage>({
      action: 'history',
      run,
      id,
      before: old.before
    }).catch(() => undefined)
    back.current = false
    const now = latest.current
    if (!next || now?.id !== id) {
      return
    }
    adding()
    latest.current = { ...now, before: next.before, parts: [...next.parts, ...now.parts] }
    show(latest.current)
  }
  const messages = useMemo(
    () =>
      !id ? undefined : mine ? joined(mine.parts, mine.task, working) : knownTurns(node, parent),
    [id, mine, working, node, parent]
  )
  return { messages, older, start: mine?.before, grown: mine?.after }
}
