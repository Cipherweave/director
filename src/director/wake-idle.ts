// A structured session takes a message at any time, so what the app has for an agent at rest is
// sent as a turn: a reminder of an open task, and a parent's team note once something in it is
// news. Hooks only carry facts into a turn that is already running; an agent at rest has none.
import { readingIndex } from './board-index'
import { SETTLE } from './task'
import { HEAD, teamNote } from './team-note'
import { again, newsLines, owe } from './receipts'
import { newsNote } from './news'
import type { Board, Chat, View } from './shared'

// A reload that only waits for a quiet moment does not count: with commands or helpers of its own
// that moment may never come, and the parent would hear nothing for as long.
/** It waits for nothing but words: no box open, nothing on its way in, not held or going. */
export const rests = (n: Chat, now: number) =>
  ['Idle', 'Done'].includes(n.state) &&
  !n.question &&
  !n.closing &&
  !n.held &&
  !n.reloading &&
  !n.archived &&
  !n.retired &&
  !n.outgoing &&
  !n.queued?.length &&
  (!n.end || now - n.end >= SETTLE)

/** The Director, a manager, or a helper with helpers of its own: who is woken by news. */
export const isParent = (board: Board, n: Chat) =>
  n.parent === null ||
  !!n.kept ||
  (readingIndex(board)?.parents.has(n.id) ??
    board.nodes.some((c) => c.parent === n.id && !c.helper && !c.observed && !c.removed))

/** One wake is one command line for Codex, and Windows ends that at about 32,000 characters. */
const MOST = 30000
/** On a command line a quote or a backslash takes two places. */
const cost = (text: string) => text.length + (text.match(/["\\]/g)?.length ?? 0)

/** What an agent at rest is to hear now, and what to call once it was handed over. */
export function pendingFor(board: Board, n: Chat, now: number) {
  const note = isParent(board, n) ? teamNote(board, n, now) : undefined
  const missed = again(n)
  const news = newsNote(n)
  const wakes = !!(n.reminder || missed || note?.wakes || news.wakes)
  if (!wakes) {
    return
  }
  const reminder = n.reminder
  // What does not fit waits for the next wake; only a part too long by itself is cut.
  let room = MOST
  const fits = (part?: string) => {
    if (!part || (room < MOST && cost(part) + 2 > room)) {
      return
    }
    room -= cost(part) + 2
    return part
  }
  const reminded = fits(reminder)
  const resent = fits(missed && [HEAD, ...missed.lines].join('\n'))
  const told = fits(news.text)
  // Whatever woke it takes along all that waits.
  const noted = fits(note?.text)
  const all = [reminded, resent, told, noted].filter(Boolean).join('\n\n')
  return {
    text: cost(all) > MOST ? all.slice(0, all.length - (cost(all) - MOST)) : all,
    sent(at = Date.now()) {
      if (reminded && n.reminder === reminder) {
        n.reminder = undefined
      }
      if (resent) {
        missed?.sent(at)
      }
      if (told) {
        news.sent()
      }
      if (noted && note) {
        owe(n, newsLines(note.text), at, note.marks)
      }
    }
  }
}

export function wakeIdle(
  view: View,
  changing: (id: string) => boolean,
  say: (n: Chat, text: string, from?: string) => unknown,
  update: () => void,
  now: number
) {
  for (const n of view.board.nodes.slice()) {
    // A chat in a terminal is woken by its own program, see waiter.ts: nothing is typed into it.
    const free = !n.interactive && n.state === 'Idle' && !!n.completedTurn && !n.restored && !!n.end
    if (!free || !rests(n, now) || changing(n.id)) {
      continue
    }
    const pending = pendingFor(view.board, n, now)
    if (!pending) {
      continue
    }
    try {
      say(n, pending.text, 'Director app')
    } catch {
      continue
    }
    pending.sent(now)
    update()
  }
}
