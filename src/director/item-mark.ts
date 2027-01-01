import type { MapCheck } from '../shared/agent-map/types'
import { givenTo, todo } from './item-state'
import type { Board, Chat } from './shared'
import { onHold } from './wait-for'

export const doneRow = 'This row is done. Add a new row for the new part.'

type Marked = {
  failure?: boolean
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
  { progress, proof, ready, release, builtIn, waits, after, clearWait, clearAfter, failure }: Marked
) {
  if (todo(item)) {
    throw new Error('Use the program’s own todo tool to edit this item.')
  }
  // A helper keeps no section: its done is ready, for its manager to see.
  if (state === 'done' && n.depth >= 2) {
    state = 'open'
    ready = true
  }
  const area = board.areas.find((a) => a.checks.includes(item))!
  if (item.state === 'done' && state !== 'done') {
    if (!failure) {
      throw new Error(doneRow)
    }
    const owner = board.nodes.find((x) => x.id === (item.assignee ?? area.manager))
    if (owner) {
      owner.health = { ...owner.health, reopened: (owner.health?.reopened ?? 0) + 1 }
    }
  }
  const hold = !!n.parent && (!clearWait || failure) && state !== 'done' && onHold(board, item)
  const keepWait = item.ready && state !== 'done' && !failure
  const keepReady = item.ready && state !== 'done' && !failure && !ready
  item.proof = (state === 'done' && proof) || undefined
  item.completed = state === 'done' ? Date.now() : undefined
  item.progress = progress || item.progress
  if (progress) {
    item.said = Date.now()
    item.saidBy = n.id
  }
  if (state === 'doing' || state === 'done' || ready) {
    item.failed = undefined
  }
  item.state = state
  item.paused = undefined
  item.ready = ready || keepReady || undefined
  if (state !== 'done' && !keepReady) {
    item.builtIn = builtIn
    // Said ready once more without another version: the one that is live still counts.
    item.installedIn = ready && !release ? item.installedIn : undefined
  }
  item.marked = Date.now()
  if (state !== 'open' || ready) {
    item.started ??= item.marked
  }
  // By whom it was done is kept: the one above that agent looks at it next.
  const maker = n.parent ? n.id : (item.maker ?? item.assignee ?? n.id)
  if (!keepReady)
    Object.assign(item, {
      question: undefined,
      asker: undefined,
      reached: undefined,
      maker: ready ? maker : undefined,
      checked: ready ? proof || item.checked : undefined,
      release: ready ? release || item.release : undefined
    })
  // A wait is said again or it is over: its setter marking the item without it ends it.
  const kept = hold || (!clearWait && item.waitsBy !== n.id) ? item.waits : undefined
  item.waits =
    state === 'doing' || keepWait || hold
      ? waits || (keepWait && !clearWait ? item.waits : kept)
      : undefined
  item.waitsBy = item.waits ? (waits ? n.id : item.waitsBy) : undefined
  item.waitsAt = item.waits ? (waits ? Date.now() : item.waitsAt) : undefined
  item.after = (state === 'doing' || keepWait) && !clearAfter ? after || item.after : undefined
  if (state === 'doing') {
    // Marked by somebody above: it stays with the helper it was given to, else with its manager.
    const manager = board.nodes.find((x) => x.id === area.manager && x.parent && !x.archived)
    // One of the program's own helpers cannot mark a row: whoever started it still answers for it.
    const helper = givenTo(board, item).findLast((x) => !x.observed)
    item.assignee = n.depth >= 2 ? n.id : (helper ?? (n.parent ? n : (manager ?? n))).id
    const owner = board.nodes.find((x) => x.id === item.assignee)
    // A helper moves only by its own mark: a note from above does not move it.
    if (owner && (owner.kept || !owner.parent || owner === n)) {
      owner.workingItem = item.id
    }
  }
  item.revision++
  item.updated = Date.now()
  return item
}
