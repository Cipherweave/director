// Pause and continue. The end of the app pauses every session and its next start brings them back
// (comeback.ts); the person can pause one. One Continue, or one message, to an agent wakes
// everything under it that the app paused; what the person paused stays paused until they continue.
import { statSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { stoppedEarly } from '../shared/agent-map/layers'
import type { Chat } from './shared'
import { enqueue } from './queue'

/** The one line a session gets when the app cut it off in the middle of a turn. */
export const CONTINUE =
  'Continue the work interrupted when Director closed. Check current progress before repeating any step.'

export type Host = {
  launch: (n: Chat, text: string, returning?: boolean) => void
  say: (n: Chat, text: string, from?: string) => unknown
}

/** How such a line begins, whatever the reason was. */
const GO_ON = 'Continue the work interrupted'

/** The agent and everything under it. */
export function tree(nodes: Chat[], top: Chat) {
  const ids = new Set([top.id])
  for (let grew = true; grew;) {
    grew = false
    for (const n of nodes) {
      if (n.parent && ids.has(n.parent) && !ids.has(n.id)) {
        ids.add(n.id)
        grew = true
      }
    }
  }
  return nodes.filter((n) => ids.has(n.id))
}

// One that ended twice by itself is not opened by a message to somebody above it either: its
// parent was told and decides.
const asleep = (n: Chat) =>
  n.state === 'Paused' && !n.task?.waits && !n.rest && !n.archived && !n.removed && !n.helper

/** What one Continue on `top` wakes: itself, and what the app paused under it. */
export function sleepers(nodes: Chat[], top: Chat) {
  return tree(nodes, top).filter(
    (n) =>
      (n === top && (n.state === 'Paused' || n.coming === 'waits')) ||
      (asleep(n) && !n.held && !stoppedEarly(n))
  )
}

/** Everything the app paused in a tab, whoever it belongs to. */
export const paused = (nodes: Chat[]) => nodes.filter((n) => asleep(n) && !n.held)

/** It was told already, and the app ended before the words went in: once is enough. */
const told = (n: Chat) =>
  !!n.queued?.some((q) => q.from === 'Director app' && q.text.startsWith(GO_ON))

/** Opens one paused session again. A session cut off mid turn is told to go on, once. */
export function resume(n: Chat, host: Host, text = CONTINUE) {
  if (n.archived || n.removed || n.retired || (n.state !== 'Paused' && n.coming !== 'waits')) {
    return false
  }
  n.rest = undefined
  if (n.task?.waits) {
    n.held = undefined
    n.state = 'Starting'
    n.line ||= 'Waiting to start'
    return true
  }
  if (n.deferred) {
    host.launch(n, '', true)
    n.held = n.cut = undefined
    n.restored = false
    return true
  }
  const silent = !n.interactive && !n.cut
  if (n.interactive || silent) {
    // First: one that cannot start keeps what it is to be told.
    host.launch(n, '', true)
  }
  const words = n.cut && !told(n) ? text : ''
  n.held = undefined
  n.cut = undefined
  n.restored = false
  if (!n.interactive) {
    if (n.coming === 'waits') {
      n.coming = undefined
    }
    if (!silent) {
      host.say(n, words || text, 'Director app')
    }
  } else if (words) {
    enqueue(n, words, 'Director app')
  }
  return true
}

/** How long the last picture may cover a program that shows something else than its prompt. */
export const COVER = 8000
/** Its program starts: its last picture stays until it shows its prompt. */
export function opens(n: Chat, returning: boolean) {
  if (!returning) {
    // It waited for room when the app closed. Marked as saved, it would never be closed when done.
    n.restored = false
  }
  if (returning && n.interactive) {
    n.coming = 'opens'
  }
}

/** Follows what a program writes: some seconds after its first words nothing covers it any more. */
export function uncovers(n: Chat, update: () => void) {
  let seen = false
  return (text: string) => {
    if (!seen && stripVTControlCharacters(text).trim()) {
      seen = true
      setTimeout(() => {
        if (n.coming === 'opens') {
          n.coming = undefined
          update()
        }
      }, COVER).unref()
    }
  }
}

/** Wakes a list, one after the other. One that cannot start says why and the rest go on. */
export function wake(list: Chat[], host: Host, update: () => void, text?: string) {
  let count = 0
  for (const n of list) {
    try {
      count += resume(n, host, text) ? 1 : 0
    } catch (err) {
      const line = err instanceof Error ? err.message : 'Could not continue.'
      Object.assign(n, { state: 'Paused', line, coming: undefined })
    }
    update()
  }
  return count
}

/** Identifies the installed program: it changes when an update replaces it. */
export function buildStamp(file = __filename) {
  // A test names the build itself (the app drops every DIRECTOR_ variable when it starts).
  if (process.env.APP_BUILD_STAMP) {
    return process.env.APP_BUILD_STAMP
  }
  try {
    const s = statSync(file)
    return `${s.size}-${Math.floor(s.mtimeMs)}`
  } catch {
    return ''
  }
}

export const updatedNote = (count: number) =>
  `Updated. ${count} agent${count === 1 ? '' : 's'} continued.`

/** One saved on the app interface goes on with the same chat in a terminal. */
export function intoTerminal(n: Chat) {
  const spec = n.task?.state === 'open' && !n.task.waits ? n.task.wish?.spec : undefined
  // It has no chat to go back to yet: without its task it would open with nothing to do.
  if (!n.interactive && !n.conversation && !n.deferred && !n.archived && spec) {
    n.deferred = { text: spec, returning: false, files: [] }
  }
  n.interactive = true
}
