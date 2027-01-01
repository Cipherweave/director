// What cannot go in now waits here, oldest first. Claude in a terminal takes everything at once, also
// while it works, and decides itself when it reads it: only a question or a closed chat makes it
// wait. In Codex a message waits for the idle prompt. Only the person's own words ever stand here.
import { quoted, untagged } from './quoted'
import { typable } from './terminal-dialog'
import type { Chat, Stored } from './shared'

type Waiting = NonNullable<Chat['queued']>[number]
/** What is typed goes in at once, as in a plain terminal. */
export const typedNow = (n: Chat) => !!n.interactive && n.agent === 'claude'

/**
 * A command that is refused. Claude takes one typed at any time, Codex not at its prompt. A phone
 * never sends one, nor a line with "!", which both programs run in a shell without asking. Looked
 * at as they are typed: a key taken out bares the sign.
 */
export const menuOnly = (text: string, n?: Chat, phone?: boolean) =>
  phone
    ? /^\s*[/!]/.test(typable(text))
    : typable(text).startsWith('/') && (!n?.interactive || (!!n.ready && n.agent !== 'claude'))

/** Why a line is not sent, for the one who wrote it: a phone has no command menu to be sent to. */
export const notSent = (text: string, n?: Chat, phone?: boolean) =>
  menuOnly(text, n, phone)
    ? phone
      ? 'A message that starts with / or ! can only be sent at the computer.'
      : 'Use the command menu in Chat.'
    : undefined

/**
 * What stands at a prompt when the words are not the person's own: they never begin with the sign
 * of a command or of a shell line, and never pass for a message of the person. Looked at as they
 * are typed: a key taken out bares the sign.
 */
export function plainWords(text: string, from: string) {
  const words = untagged(typable(text))
  return /^\s*[!/#]/.test(words) ? `From ${quoted(from)}:\n${words}` : words
}

/** True while nothing can be typed in. */
export function mustWait(n: Chat, reloading: boolean) {
  if (
    reloading ||
    n.keeper?.state === 'waiting' ||
    !!n.pending ||
    !!n.question ||
    n.state === 'Waiting for you' ||
    // One is being typed, or something stands over the input box.
    !!n.outgoing ||
    !!n.covered
  ) {
    return true
  }
  if (typedNow(n)) {
    return !!n.coming || n.state === 'Starting' || n.state === 'Connection lost'
  }
  return n.state === 'Working' || n.state === 'Waiting' || (!!n.interactive && !n.ready)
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
  // One of pictures alone has no words.
  if (!q || (!text.trim() && !q.files?.length)) {
    return false
  }
  // The same words are typed as they would have been before.
  if (q.text !== text) {
    q.words = undefined
  }
  q.text = text
  q.held = q.stays = undefined
  return true
}

/**
 * The oldest message that can go in does. Nothing overtakes one the person is editing. One that
 * stays from before the program or the app ended is never typed again by itself.
 */
export function nextQueued(n: Chat, wait: (q: Waiting) => boolean, say: (q: Waiting) => void) {
  const at = n.queued?.findIndex((q) => q.held || (!q.stays && !wait(q))) ?? -1
  if (at === -1 || n.queued![at].held) {
    return
  }
  const [next] = n.queued!.splice(at, 1)
  try {
    say(next)
  } catch {
    n.queued!.splice(at, 0, next)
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
