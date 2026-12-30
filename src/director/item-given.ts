// Which item a helper was started for. The app sets and keeps this link: no agent has to mark
// anything for the list to show who works on what.
import { randomUUID } from 'node:crypto'
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { boardIndex } from './board-index'
import { matching } from './item-words'
import { currentRow, sections, todo } from './item-state'
import { quoted } from './quoted'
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

/**
 * Begun by this helper: it is in progress. A finished row stays finished, with all that was said of
 * it, whoever looks at it once more: only a failure with its reason takes it back.
 */
export function link(item: MapCheck, helper: Chat) {
  item.given = [...(item.given ?? []).filter((id) => id !== helper.id), helper.id]
  helper.workingItem = item.id
  if (!item.ready && item.state !== 'done') {
    item.assignee = helper.id
    Object.assign(item, AFRESH, { state: 'doing', proof: undefined, completed: undefined })
    item.paused = undefined
    item.started ??= Date.now()
  }
  item.updated = Date.now()
  item.revision++
}

/**
 * A helper the program started with its own tool is on the row its starter is on at that moment.
 * Nothing else of the row changes: nobody said anything about it. A finished row takes nobody.
 */
export function joinRow(board: Board, starter: Chat, helper: Chat) {
  const item = currentRow(board, starter)
  if (!item || item.state === 'done' || item.ready || item.installedIn) {
    return
  }
  item.given = [...(item.given ?? []), helper.id]
  item.started ??= Date.now()
  helper.workingItem = item.id
}

export function unlink(board: Board, item: MapCheck, helper: Chat) {
  item.given = (item.given ?? []).filter((id) => id !== helper.id)
  if (item.assignee === helper.id) {
    // A program's own helper is never the holder of a row: it is gone after its one answer.
    const others = item.given.filter((id) => !boardIndex(board).alive(id)?.observed)
    item.assignee = others.at(-1) ?? helper.parent ?? undefined
  }
  item.updated = Date.now()
  item.revision++
}

/**
 * The rows a start names, found before the helper starts so a wrong name refuses the start. The
 * app guesses no row.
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
 * The rows an agent is on, in one line, for whoever started it or hears of it: as they stand in
 * the checklist, so an old line is seen. The app changes none itself.
 */
export function rowLine(board: Board, n: Chat) {
  const rows = board.areas
    .flatMap((a) => a.checks)
    .filter((c) => c.state !== 'done' && (c.given?.includes(n.id) || c.id === n.workingItem))
    .map((c) => {
      const mark = c.failed ? 'failed' : c.ready ? 'ready' : c.state
      return `${quoted(c.text, 60)} (${mark}${c.progress ? `: ${quoted(c.progress, 60)}` : ''})`
    })
  const more = rows.length > 3 ? ` and ${rows.length - 3} more` : ''
  return rows.length ? `Checklist: ${rows.slice(0, 3).join(', ')}${more}` : undefined
}
