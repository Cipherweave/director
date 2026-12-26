// A short note per agent: what is done, what is next, what blocks it. Director keeps it from the
// agent's own reports and puts it first in the fresh session of a reload that was asked for.
import type { Chat } from './shared'

export type Progress = { done: string[]; next?: string; blockers: string[]; at: number }

const KEEP_DONE = 12
const KEEP_BLOCKERS = 4
const WIDTH = 300
const clip = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > WIDTH ? `${t.slice(0, WIDTH - 1).trimEnd()}…` : t
}

/** `blocker: null` clears the blockers. Empty text is ignored. */
export function recordProgress(
  n: Chat,
  input: { done?: string; next?: string; blocker?: string | null }
) {
  const p: Progress = n.progress ?? { done: [], blockers: [], at: 0 }
  if (input.done?.trim()) {
    p.done = [...p.done, clip(input.done)].slice(-KEEP_DONE)
  }
  if (input.next?.trim()) {
    p.next = clip(input.next)
  }
  if (input.blocker === null) {
    p.blockers = []
  } else if (input.blocker?.trim()) {
    p.blockers = [
      ...p.blockers.filter((b) => b !== clip(input.blocker!)),
      clip(input.blocker)
    ].slice(-KEEP_BLOCKERS)
  }
  p.at = Date.now()
  n.progress = p
}

/** An agent's own one line update: "Blocked: ..." is a blocker, anything else is what it does next. */
export function recordNote(n: Chat, note: string) {
  const blocked = note.match(/^\s*(?:blocked|waiting)\b[:\s-]*(.+)/i)
  if (blocked) {
    recordProgress(n, { blocker: blocked[1] })
  } else {
    recordProgress(n, { next: note, blocker: null })
  }
}

export function progressText(n: Chat) {
  const p = n.progress
  if (!p) {
    return undefined
  }
  return [
    p.done.length && `Done: ${p.done.join('; ')}`,
    p.next && `Next: ${p.next}`,
    p.blockers.length && `Blocked: ${p.blockers.join('; ')}`
  ]
    .filter(Boolean)
    .join('\n')
}
