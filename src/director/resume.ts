// The person continues one chat. At app startup, comeback.ts brings back saved chats.
import { critical } from './signals'
import { statSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import type { Chat, Stored } from './shared'

export type Host = {
  launch: (
    n: Chat,
    text: string,
    returning?: boolean,
    files?: Stored[],
    force?: boolean,
    continueTurn?: boolean
  ) => void
}

/** Everything the app paused in a tab, whoever it belongs to. */
export const paused = (nodes: Chat[]) =>
  nodes.filter(
    (n) =>
      n.state === 'Paused' && !n.task?.waits && !n.archived && !n.removed && !n.helper && !n.held
  )

export const canContinue = (n: Chat) =>
  (n.state === 'Paused' || n.coming === 'waits') &&
  !n.archived &&
  !n.removed &&
  !n.retired &&
  !n.helper

/** Opens a paused session with its saved chat. Only startup after a build change can continue a turn. */
export function resume(n: Chat, host: Host, continueTurn = false) {
  if (!canContinue(n)) {
    return false
  }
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
  // First: one that cannot start keeps its place.
  host.launch(n, '', true, undefined, undefined, continueTurn)
  n.held = n.cut = undefined
  n.restored = false
  if (n.coming === 'waits') {
    n.coming = undefined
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
export function wake(list: Chat[], host: Host, update: () => void, continueTurn = false) {
  let count = 0
  for (const n of list) {
    try {
      count += resume(n, host, continueTurn) ? 1 : 0
    } catch (err) {
      critical('chat resume', 'resume', err)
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
  `Updated. ${count} agent${count === 1 ? '' : 's'} open again.`

/** One saved on the app interface goes on with the same chat in a terminal. */
export function intoTerminal(n: Chat) {
  const spec = n.task?.state === 'open' && !n.task.waits ? n.task.wish?.spec : undefined
  // It has no chat to go back to yet: without its task it would open with nothing to do.
  if (!n.interactive && !n.conversation && !n.deferred && !n.archived && spec) {
    n.deferred = { text: spec, returning: false, files: [] }
  }
  n.interactive = true
}
