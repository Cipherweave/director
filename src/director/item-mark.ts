import type { MapCheck } from '../shared/agent-map/types'
import { dropMade } from './item-given'
import { givenTo, todo } from './item-state'
import { confirmBuild } from './ready-state'
import type { Board, Chat } from './shared'

type Marked = {
  progress?: string
  proof?: string
  ready?: boolean
  release?: string
  builtIn?: string
  waits?: string
  after?: string
}
export function mark(
  board: Board,
  n: Chat,
  item: MapCheck,
  state: MapCheck['state'],
  { progress, proof, ready, release, builtIn, waits, after }: Marked
) {
  if (todo(item)) {
    throw new Error('Use the program’s own todo tool to edit this item.')
  }
  if (state === 'done') {
    confirmBuild(board, n, item)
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
  item.state = state
  item.paused = undefined
  item.ready = ready || undefined
  if (state !== 'done') {
    item.builtIn = builtIn
    item.installedIn = undefined
  }
  item.marked = Date.now()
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
  item.waits = state === 'doing' ? waits || item.waits : undefined
  item.after = state === 'doing' ? after || item.after : undefined
  if (state === 'doing') {
    // Marked by somebody above: it stays with the helper it was given to, else with its manager.
    const manager = board.nodes.find((x) => x.id === area.manager && x.parent && !x.archived)
    const helper = givenTo(board, item).at(-1)
    item.assignee = n.depth >= 2 ? n.id : (helper ?? (n.parent ? n : (manager ?? n))).id
    const owner = board.nodes.find((x) => x.id === item.assignee)
    if (owner && (owner.kept || !owner.parent)) {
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
