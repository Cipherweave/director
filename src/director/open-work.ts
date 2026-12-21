// A manager that rests while its section still has open items nobody works on: the app asks it
// once to go on. What it answers reaches who started it like any answer. Once per change of that list, so it never goes round
// in circles, and no agent has to remember to look.
import { freeFor } from './free-work'
import { pushSpeaks } from './push'
import { ONLY_NAMES, quoted } from './quoted'
import { running, SETTLE } from './task'
import type { Board, Chat, View } from './shared'

export const left = (board: Board, n: Chat) => freeFor(board, n).map((f) => f.item)

const CLI = 'director orchestration checklist'
const SHOWN = 8
const BY_HAND = `Mark each: ${CLI} --doing "words", then --done "words" --proof "how you checked", or --ready "words" --in BUILD --proof "test passed" when only installation remains. Already done: mark it. External wait: --doing "words" --waits "who: what".`
const SAY =
  'Already done: say how it was checked and where the person has it. Waiting for a person: ask the question.'

const named = (items: { text: string }[]) =>
  items
    .slice(0, SHOWN)
    .map((c) => quoted(c.text, 90))
    .join(', ') + (items.length > SHOWN ? ` and ${items.length - SHOWN} more` : '')
const count = (n: number) => `${n} open item${n === 1 ? '' : 's'}`

const resting = (view: View, n: Chat, now: number) =>
  !!n.kept &&
  !!n.parent &&
  n.state === 'Idle' &&
  !n.archived &&
  !n.retired &&
  !n.closing &&
  !n.held &&
  !n.question &&
  !n.reading &&
  !n.restored &&
  !n.trouble &&
  !!n.completedTurn &&
  (!n.interactive || !!n.ready) &&
  now - (n.end ?? now) >= SETTLE &&
  !running(view, n)

export function openWork(view: View, now: number, ask: (n: Chat, text: string) => void) {
  for (const n of view.board.nodes.slice()) {
    if (!resting(view, n, now)) {
      continue
    }
    const items = freeFor(view.board, n).map((f) => f.item)
    const key = items.map((c) => c.id).join()
    if (!key) {
      n.openAsked = undefined
      n.reminder = undefined
      continue
    }
    if (n.openAsked?.key !== key) {
      if (pushSpeaks(n)) {
        continue
      }
      n.openAsked = { key }
      ask(
        n,
        `Your section has ${count(items.length)} and nobody works on ${items.length === 1 ? 'it' : 'them'}: ${named(items)}. Work on them now, yourself or with helpers. ${view.settings?.keepList === false ? BY_HAND : SAY} ${ONLY_NAMES}`
      )
    }
  }
}

/** Items that came into its section while it works: told after the step it is on. */
export function newItems(board: Board, n: Chat, seen: Set<string>, kept = false) {
  const fresh =
    n.parent && n.kept
      ? freeFor(board, n)
          .map((f) => f.item)
          .filter((c) => !seen.has(c.id))
      : []
  fresh.forEach((c) => seen.add(c.id))
  return fresh.length
    ? `New in your checklist section: ${named(fresh)}. ${kept ? '' : `Mark the one you work on: ${CLI} --doing "words". `}${ONLY_NAMES}`
    : undefined
}
