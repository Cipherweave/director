import { useEffect, useRef, useState } from 'react'
import { duration } from '../shared/agent-map/layers'
import type { Chat } from './shared'

/** When the current turn began, kept per session while it works, so a tab switch does not restart it. */
const starts = new Map<string, number>()
function turnStart(node: Chat) {
  for (let i = node.messages.length - 1; i >= 0; i--) {
    const m = node.messages[i]
    if (m.from === 'You') {
      return m.at ?? Date.now()
    }
    if (m.from !== node.name) {
      break
    }
  }
  return Date.now()
}
/** Since when it works. Asked only while it does: a turn that ended must not give its start to the next. */
export function since(node: Chat, working: boolean, before = 0) {
  if (!working) {
    starts.delete(node.id)
    return before
  }
  if (!starts.has(node.id)) {
    // Another agent may have woken it: then it works since then, not since the person's last words.
    starts.set(node.id, Math.max(turnStart(node), node.workingSince ?? 0))
  }
  return starts.get(node.id)!
}

/** What it does now, in words. */
export function signWords(node: Pick<Chat, 'line' | 'messages' | 'writing'>) {
  const running = node.messages.findLast((m) => m.result === 'running')
  return node.line === 'Confirming handover'
    ? 'Reloading'
    : running
      ? running.doing || running.text
      : node.writing
        ? 'Writing a reply'
        : 'Thinking'
}

/** Quick steps would make the words flicker: new ones show once they last, and then stay a moment. */
export const SETTLE = 250
export const STAY = 1200
function useSettled(words: string) {
  const [shown, show] = useState({ words, since: -STAY })
  useEffect(() => {
    if (words === shown.words) {
      return
    }
    const timer = setTimeout(
      () => show({ words, since: performance.now() }),
      shown.words === 'Thinking' || shown.words === 'Writing a reply'
        ? SETTLE
        : Math.max(SETTLE, shown.since + STAY - performance.now())
    )
    return () => clearTimeout(timer)
  }, [words, shown])
  return shown.words
}

function Time({ since }: { since: number }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <span className="working-time" aria-hidden="true">
      {duration(Math.max(0, now - since))}
    </span>
  )
}

/**
 * Three round dots that trade their sizes; while it thinks they also roll around each other.
 * Both loops begin and end in one pose, so the kind changes only there, without a jump.
 */
function Mark({ thinking }: { thinking: boolean }) {
  const [kind, change] = useState({ rolls: thinking, first: true })
  return (
    <span
      // Drawn anew, so both loops start together; only the first time do the dots come apart.
      key={String(kind.rolls)}
      className="work-mark"
      data-first={kind.first || undefined}
      data-rolls={kind.rolls || undefined}
      aria-hidden="true"
      onAnimationIteration={(e) => {
        if (e.target === e.currentTarget && kind.rolls !== thinking) {
          change({ rolls: thinking, first: false })
        }
      }}
    >
      <i />
      <i />
      <i />
    </span>
  )
}

function Line({ node, since }: { node: Chat; since: number }) {
  const words = useSettled(signWords(node))
  return (
    <>
      <Mark thinking={words === 'Thinking'} />
      <span className="working-words" key={words}>
        {words}…
        <i data-words={`${words}…`} aria-hidden="true" />
      </span>
      <Time since={since} />
    </>
  )
}

/** How long the sign takes to go: its dots come together and it fades (steps.css). */
const LEAVE = 300

/**
 * The one sign of work. It stands in the row over the box, where the state stands when nothing runs:
 * that row is always there, so neither its coming nor its going moves the text above it. A chat
 * without a box has it at its end.
 */
export function WorkingSign({ node, working }: { node: Chat; working: boolean }) {
  const [there, stay] = useState(working)
  const last = useRef({ node, since: 0 })
  last.current = {
    node: working ? node : last.current.node,
    since: since(node, working, last.current.since)
  }
  useEffect(() => {
    if (working) {
      stay(true)
      return
    }
    const timer = setTimeout(() => stay(false), LEAVE)
    return () => clearTimeout(timer)
  }, [working, node.id])
  return (
    <div className="working-line" role="status" data-leaving={!working || undefined}>
      {(working || there) && <Line {...last.current} />}
    </div>
  )
}
