// A message sent to a session that is mid turn waits here and goes in, oldest first, at the
// session's next idle prompt, or sooner after a step of its work (hand-in.ts). It waits for a
// question on the screen too: nothing is refused and nothing is lost.
import type { Chat, Stored } from './shared'

/** True while a message cannot be typed in now, though nothing on screen asks the person. */
export function mustWait(n: Chat, reloading: boolean) {
  return (
    reloading ||
    !!n.pending ||
    !!n.question ||
    n.state === 'Waiting for you' ||
    !!n.outgoing ||
    n.state === 'Working' ||
    n.state === 'Waiting' ||
    (!!n.interactive && !n.ready)
  )
}

export function enqueue(n: Chat, text: string, from: string, files: Stored[] = []) {
  if ((n.queued?.length ?? 0) >= 50) {
    throw new Error('Fifty messages are waiting already.')
  }
  // Each has its own moment: it is what one is edited and taken back by.
  const at = Math.max(Date.now(), (n.queued?.at(-1)?.at ?? 0) + 1)
  const entry = { text, from, at, ...(files.length ? { files } : {}) }
  n.queued = [...(n.queued ?? []), entry]
  return entry
}

/** Takes one waiting message back out (the person changed their mind). */
export function unqueue(n: Chat, at: number) {
  const before = n.queued?.length ?? 0
  n.queued = n.queued?.filter((q) => q.at !== at)
  if (!n.queued?.length) {
    n.queued = undefined
  }
  return before !== (n.queued?.length ?? 0)
}

/** The person is editing one: it and everything after it wait until they are done. */
export function holdQueued(n: Chat, at: number, held: boolean) {
  for (const q of n.queued ?? []) {
    q.held = (held && q.at === at) || undefined
  }
}

/** New words for a waiting message. False when the agent has already taken it. */
export function rewrite(n: Chat, at: number, text: string) {
  const q = n.queued?.find((x) => x.at === at)
  if (!q) {
    return false
  }
  q.text = text
  q.held = undefined
  return true
}

/** The oldest waiting message goes in as soon as the session can take it. */
export function nextQueued(
  n: Chat,
  wait: boolean,
  say: (q: NonNullable<Chat['queued']>[number]) => void
) {
  if (!n.queued?.length || n.queued[0].held || wait) {
    return
  }
  const next = n.queued.shift()!
  try {
    say(next)
  } catch {
    n.queued.unshift(next)
  }
}

export function unsentStart(n: Chat) {
  if (n.archived || n.removed || n.retired) {
    return
  }

  if (n.deferred) {
    return n.deferred
  }
  if (n.agent === 'codex' && n.first && n.outgoing) {
    return { text: n.first.text, returning: !!n.conversation, files: [] }
  }
}
