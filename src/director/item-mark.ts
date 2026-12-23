import type { MapCheck } from '../shared/agent-map/types'
import { dropMade } from './item-given'
import { givenTo, todo } from './item-state'
import type { Board, Chat } from './shared'

type Marked = {
  progress?: string
  proof?: string
  ready?: boolean
  release?: string
  builtIn?: string
  waits?: string
  after?: string
  /** `--clear-wait` or `--waits ""`: the wait is over, in any state. */
  clearWait?: boolean
  clearAfter?: boolean
}
export function mark(
  board: Board,
  n: Chat,
  item: MapCheck,
  state: MapCheck['state'],
  { progress, proof, ready, release, builtIn, waits, after, clearWait, clearAfter }: Marked
) {
  if (todo(item)) {
    throw new Error('Use the program’s own todo tool to edit this item.')
  }
  // Only the Director ticks done. For everyone else finished means: waiting for the check.
  if (state === 'done' && n.parent) {
    state = 'open'
    ready = true
  }
  const area = board.areas.find((a) => a.checks.includes(item))!
  if (item.state === 'done' && state !== 'done') {
    const owner = board.nodes.find((x) => x.id === (item.assignee ?? area.manager))
    if (owner) {
      owner.health = { ...owner.health, reopened: (owner.health?.reopened ?? 0) + 1 }
    }
  }
  item.proof = state === 'done' ? proof : undefined
  item.completed = state === 'done' ? Date.now() : undefined
  item.progress = progress || item.progress
  if (state === 'doing' || state === 'done' || ready) {
    item.failed = undefined
  }
  item.state = state
  item.paused = undefined
  item.ready = ready || undefined
  if (state !== 'done') {
    item.builtIn = builtIn
    item.installedIn = undefined
  }
  item.marked = Date.now()
  if (state !== 'open' || ready) {
    item.started ??= item.marked
  }
  // By whom it was done is kept: the one above that agent looks at it next.
  const maker = n.parent ? n.id : (item.maker ?? item.assignee ?? n.id)
  Object.assign(item, {
    question: undefined,
    asker: undefined,
    reached: undefined,
    maker: ready ? maker : undefined,
    checked: ready ? proof || item.checked : undefined,
    release: ready ? release || item.release : undefined
  })
  // A wait is said again or it is over: its setter marking the item without it ends it.
  const kept = !clearWait && item.waitsBy !== n.id ? item.waits : undefined
  item.waits = state === 'doing' ? waits || kept : undefined
  item.waitsBy = item.waits ? (waits ? n.id : item.waitsBy) : undefined
  item.waitsAt = item.waits ? (waits ? Date.now() : item.waitsAt) : undefined
  item.after = state === 'doing' && !clearAfter ? after || item.after : undefined
  if (state === 'doing') {
    // Marked by somebody above: it stays with the helper it was given to, else with its manager.
    const manager = board.nodes.find((x) => x.id === area.manager && x.parent && !x.archived)
    const helper = givenTo(board, item).at(-1)
    item.assignee = n.depth >= 2 ? n.id : (helper ?? (n.parent ? n : (manager ?? n))).id
    const owner = board.nodes.find((x) => x.id === item.assignee)
    // A helper moves only by its own mark: a note from above does not move it.
    if (owner && (owner.kept || !owner.parent || owner === n)) {
      owner.workingItem = item.id
    }
    if (n.depth >= 2) {
      dropMade(board, n, item)
    }
  }
  item.revision++
  item.updated = Date.now()
  return item
}
