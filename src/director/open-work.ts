import { readBoardFacts } from './board-index'
// A manager that rests while its section still has open items nobody works on: the app tells it
// so, once per change of that list, so it never goes round in circles. What it answers reaches who
// started it like any answer.
import { freeFor } from './free-work'
import { pushSpeaks } from './push'
import { ONLY_NAMES, quoted } from './quoted'
import { running, SETTLE } from './task'
import type { Board, Chat, View } from './shared'

export const left = (board: Board, n: Chat) => freeFor(board, n).map((f) => f.item)

const SHOWN = 8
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
  !n.restored &&
  !n.trouble &&
  !!n.completedTurn &&
  (!n.interactive || !!n.ready) &&
  now - (n.end ?? now) >= SETTLE &&
  !running(view, n)

export function openWorkPlan(view: View, now: number) {
  return readBoardFacts(view.board, () => {
    const plan: { node: Chat; key?: string; text?: string }[] = []
    for (const n of view.board.nodes.slice()) {
      if (!resting(view, n, now)) {
        continue
      }
      const items = freeFor(view.board, n).map((f) => f.item)
      const key = items.map((c) => c.id).join()
      if (!key) {
        plan.push({ node: n })
        continue
      }
      if (n.openAsked?.key !== key && !pushSpeaks(n)) {
        plan.push({
          node: n,
          key,
          text: `${count(items.length)} in your section, nobody on ${items.length === 1 ? 'it' : 'them'}: ${named(items)}. ${ONLY_NAMES}`
        })
      }
    }
    return plan
  })
}
export function openWork(view: View, now: number, ask: (n: Chat, text: string) => void) {
  const plan = openWorkPlan(view, now)
  for (const { node, key, text } of plan) {
    if (!key) {
      node.openAsked = undefined
      node.reminder = undefined
    } else {
      node.openAsked = { key }
      ask(node, text!)
    }
  }
}

/** Items that came into its section while it works: told after the step it is on. */
export function newItems(board: Board, n: Chat, seen: Set<string>) {
  const fresh =
    n.parent && n.kept
      ? freeFor(board, n)
          .map((f) => f.item)
          .filter((c) => !seen.has(c.id))
      : []
  fresh.forEach((c) => seen.add(c.id))
  return fresh.length ? `New in your checklist section: ${named(fresh)}. ${ONLY_NAMES}` : undefined
}
