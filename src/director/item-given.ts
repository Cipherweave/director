// Which item a helper was started for. The app sets and keeps this link: no agent has to mark
// anything for the list to show who works on what.
import { randomUUID } from 'node:crypto'
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { matching } from './item-words'
import { sections, todo } from './item-state'
import type { Board, Chat } from './shared'

/** Begun again: what was said of it before no longer counts. */
const AFRESH = {
  failed: undefined,
  builtIn: undefined,
  installedIn: undefined,
  ready: undefined,
  maker: undefined,
  checked: undefined,
  reached: undefined,
  release: undefined,
  question: undefined,
  asker: undefined
}
type Ask = { item?: string; items?: string[]; add?: string }

/** Begun by this helper: it is in progress, and what was said of the finished work is over. */
export function link(item: MapCheck, helper: Chat) {
  item.given = [...(item.given ?? []).filter((id) => id !== helper.id), helper.id]
  item.assignee = helper.id
  Object.assign(item, AFRESH, { state: 'doing', proof: undefined, completed: undefined })
  item.paused = undefined
  item.started ??= Date.now()
  helper.workingItem = item.id
  item.updated = Date.now()
  item.revision++
}

export function unlink(item: MapCheck, helper: Chat) {
  item.given = (item.given ?? []).filter((id) => id !== helper.id)
  if (item.assignee === helper.id) {
    item.assignee = item.given.at(-1) ?? helper.parent ?? undefined
  }
  item.updated = Date.now()
  item.revision++
}

/**
 * The rows a start names, found before the helper starts so a wrong name refuses the start. The
 * app guesses no row: a helper without one is said to its manager (turn-note.ts).
 */
export function itemFor(board: Board, parent: Chat, { item, items, add }: Ask) {
  const areas = parent.depth <= 1 ? sections(board, parent) : []
  const open = areas.flatMap((a) => a.checks).filter((c) => c.state !== 'done' && !todo(c))
  const found = [...(items ?? []), ...(item ? [item] : [])].map((said) => matching(open, said))
  return (helper: Chat) => {
    const area: MapArea | undefined = areas[0]
    if (add && area && !found.length) {
      const made: MapCheck = {
        id: randomUUID(),
        text: add.trim(),
        state: 'open',
        created: Date.now(),
        revision: 0
      }
      area.checks.push(made)
      found.push(made)
    }
    for (const c of [...new Set(found)].toReversed()) {
      link(c, helper)
    }
  }
}

/**
 * It marked another item itself: the line an earlier version of the app made from its task is not
 * needed.
 */
export function dropMade(board: Board, n: Chat, marked: MapCheck) {
  for (const area of board.areas) {
    area.checks = area.checks.filter(
      (c) => c === marked || !c.auto || c.state === 'done' || c.given?.join() !== n.id
    )
  }
}
