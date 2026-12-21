import { listKeeper } from './keep-list'
import { caller } from './read-call'
import { recorder } from './signals'
import { queueNews } from './news'
import { STOPPED } from '../shared/agent-map/layers'
import { openWork } from './open-work'
import { soloWork } from './solo-work'
import { untagged } from './quoted'
import { isHelper } from './task'
import { ALREADY_OPEN } from './terminal-report'
import type { Chat, View } from './shared'

/** An answer is often given at once: only a question that stays is worth a message. */
const QUESTION = 20000
const AGAIN = 600000
export const START =
  'Its program ended in the middle of its work; Director opened the same chat again.'

const here = (n?: Chat) => !!n && !n.archived && !n.removed && !n.retired && !n.closing

/** The parents that should hear it: the first one there, and above it when that one is paused. */
export function listeners(nodes: Chat[], n: Chat) {
  const found: Chat[] = []
  let id = n.parent
  for (let i = 0; id && i < 16; i++) {
    const parent = nodes.find((x) => x.id === id)
    if (parent && here(parent)) {
      found.push(parent)
      if (parent.state !== 'Paused') {
        break
      }
    }
    id = parent?.parent ?? null
  }
  return found
}

export function notices(view: View, update: () => void) {
  const asking = new Map<string, { at: number; told?: boolean }>()
  const alone = soloWork(view.board, update)
  const list = listKeeper(view, caller(view), update, recorder('checklist'))
  function tell(n: Chat, text: string) {
    for (const parent of listeners(view.board.nodes, n)) {
      queueNews(parent, untagged(`${n.name}: ${text}`))
    }
    update()
  }
  function ask(n: Chat, text: string) {
    n.reminder = text
    update()
  }
  return {
    tell,
    ask,
    tick(now: number) {
      alone(now)
      list.tick(now)
      openWork(view, now, ask)
      for (const n of view.board.nodes) {
        n.askedAt = n.question ? (n.askedAt ?? now) : undefined
        if (!n.question || !here(n) || !n.parent || n.helper) {
          asking.delete(n.id)
          continue
        }
        const a = asking.get(n.id) ?? { at: now }
        asking.set(n.id, a)
        if (!a.told && now - a.at >= QUESTION) {
          a.told = true
          tell(n, 'waits for an answer in its terminal.')
        }
      }
    }
  }
}

/**
 * A program ended by itself. In the middle of work, or with its task still open, it is opened
 * once more with the same chat; a second end within ten minutes is left for the parent.
 */
export function ended(
  n: Chat,
  working: boolean,
  now: number,
  up = false
): 'again' | 'over' | undefined {
  if (n.helper || n.archived || n.closing || n.held) {
    return
  }
  // The Director has nobody above it to decide: once it was up at its prompt, its terminal is simply
  // there again, at rest or not. One that never came up keeps the reason it gave.
  if (n.parent ? !(isHelper(n) ? n.task?.state !== 'handed in' : working) : !working && !up) {
    return
  }
  const again = !n.reopened || now - n.reopened > AGAIN
  n.line = STOPPED
  n.cut = working || !!n.parent
  if (again) {
    n.reopened = now
  }
  return again ? 'again' : 'over'
}

export function afterEnd(
  n: Chat,
  working: boolean,
  reason: string,
  tell: (n: Chat, text: string) => void,
  reopen: () => void,
  up = false
) {
  // Open elsewhere: a second start would only be refused again.
  const next = reason.startsWith(ALREADY_OPEN) ? 'over' : ended(n, working, Date.now(), up)
  if (next) {
    tell(n, `stopped before finishing. ${next === 'again' ? START : reason}`)
  }
  if (next === 'again') {
    // Not one that its parent or the person removed or paused in the meantime.
    setTimeout(() => here(n) && !n.held && reopen(), 1500)
  }
}
