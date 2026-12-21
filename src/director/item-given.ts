// Which item a helper was started for. The app sets and keeps this link: no agent has to mark
// anything for the list to show who works on what.
import { randomUUID } from 'node:crypto'
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { matching } from './checklist'
import { givenTo, sections, todo } from './item-state'
import type { Board, Chat } from './shared'

/** Begun again: what was said of it before no longer counts. */
const AFRESH = {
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
type Ask = { item?: string; add?: string; title: string }

/**
 * Found before the helper starts, so a wrong name refuses the start. Without a name the title of
 * the task finds the item. Where it finds none the helper helps with the item its manager is on,
 * and only a manager with no open item gets a new one.
 */
export function itemFor(board: Board, parent: Chat, { item, add, title }: Ask) {
  const areas = parent.depth <= 1 ? sections(board, parent) : []
  const open = areas.flatMap((a) => a.checks).filter((c) => c.state !== 'done' && !todo(c))
  let found: MapCheck | undefined
  if (item) {
    found = matching(open, item)
  } else if (!add) {
    try {
      found = matching(open, title)
    } catch {
      // No item says it yet.
    }
  }
  if (!found && !add && open.length) {
    const on =
      open
        .filter((c) => c.state === 'doing')
        .toSorted((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0] ??
      open.find((c) => !c.ready && !givenTo(board, c).length) ??
      open[0]
    // Not given to the helper: what it hands in is a part, the item is the manager's to finish.
    return () => {
      parent.workingItem = on.id
      if (on.state !== 'doing' && !givenTo(board, on).length) {
        Object.assign(on, {
          state: 'doing',
          assignee: parent.id,
          ...AFRESH,
          updated: Date.now()
        })
        on.paused = undefined
        on.revision++
      }
    }
  }
  return (helper: Chat) => {
    const area: MapArea | undefined = areas[0]
    if (!found && area) {
      found = {
        id: randomUUID(),
        text: (add || title).trim(),
        state: 'open',
        auto: !add || undefined,
        created: Date.now(),
        revision: 0
      }
      area.checks.push(found)
    }
    if (found) {
      found.given = [...(found.given ?? []), helper.id]
      found.assignee = helper.id
      Object.assign(found, AFRESH)
      found.updated = Date.now()
      found.revision++
    }
  }
}

/** It marked another item itself: the line the app had made from its task is not needed. */
export function dropMade(board: Board, n: Chat, marked: MapCheck) {
  for (const area of board.areas) {
    area.checks = area.checks.filter(
      (c) => c === marked || !c.auto || c.state === 'done' || c.given?.join() !== n.id
    )
  }
}
