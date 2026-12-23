import { readBoardFacts } from './board-index'
// Open items nobody works on, per section, and whom to tell. Counting only: no agent is asked.
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { matching } from './item-words'
import { itemMark, sections, todo } from './item-state'
import type { Board, Chat } from './shared'

/** The two new marks: `--waits "Sam: the price"` (a person) and `--after "other item"`. */
export type Mark = MapCheck

export type Free = { area: MapArea; item: Mark }

const said = (text?: string) => !!text?.trim()

/** The item `--after` names, by the same words the list uses; none or unclear = none. */
function target(all: Mark[], c: Mark) {
  try {
    const hit = matching(
      all.filter((x) => x !== c),
      c.after!,
      false
    )
    return hit
  } catch {
    return undefined
  }
}

/** Still ahead of it: open or being worked on. Built (ready) and done let the next one start. */
const ahead = (c: Mark) => c.state !== 'done' && !c.ready

/**
 * Items an `--after` mark holds back. A name that finds nothing (or says two things) holds
 * nothing, and the members of a circle hold nothing, so a mistake can never hide work for ever.
 */
export function held(board: Board) {
  return readBoardFacts(board, () => {
    const all = board.areas.flatMap((a) => a.checks).filter((c) => !todo(c)) as Mark[]
    const next = new Map<Mark, Mark>()
    for (const c of all) {
      const t = said(c.after) && c.state !== 'done' ? target(all, c) : undefined
      if (t) {
        next.set(c, t)
      }
    }
    const circle = new Set<Mark>()
    for (const start of next.keys()) {
      const seen: Mark[] = []
      for (let c = next.get(start), i = 0; c && i < 64; c = next.get(c), i++) {
        if (c === start) {
          seen.push(start)
          break
        }
      }
      if (seen.length) {
        // `start` leads back to itself: it is in a circle.
        circle.add(start)
      }
    }
    const out = new Set<Mark>()
    for (const [c, t] of next) {
      if (!circle.has(c) && ahead(t)) {
        out.add(c)
      }
    }
    return out
  })
}

/**
 * Free: open, not built, not done, nobody on it (itemMark says `open`: not worked on, not
 * spinning for a command of its own), not the program's own todo, nobody waited for, nothing
 * ahead of it. A helper that stopped gives its item back at once.
 */
export function freeIn(board: Board): Free[] {
  return readBoardFacts(board, () => {
    const hold = held(board)
    return board.areas.flatMap((area) =>
      (area.checks as Mark[])
        .filter(
          (item) =>
            !todo(item) &&
            item.state !== 'done' &&
            !said(item.waits) &&
            !hold.has(item) &&
            ['open', 'started'].includes(itemMark(board, area, item))
        )
        .map((item) => ({ area, item }))
    )
  })
}

/** What one agent answers for, in the order of its sections: the manager, or for the Director what has no manager. */
export function freeFor(board: Board, n: Chat) {
  return readBoardFacts(board, () => {
    const mine = new Set(sections(board, n))
    return freeIn(board).filter((f) => mine.has(f.area))
  })
}

/** The same list for everyone who answers for a section: who to tell, and what. */
export function freeBy(board: Board, agents: Chat[]) {
  return readBoardFacts(board, () => {
    return agents
      .map((to) => ({ to, items: freeFor(board, to).map((f) => f.item) }))
      .filter((g) => g.items.length)
  })
}

/** One key for one list of free items: whoever spoke about it, the other stays silent. */
export const workKey = (items: { id: string }[]) => items.map((c) => c.id).join()
