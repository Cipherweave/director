// Who works on what, read from the board: the marks of the checklist follow from this alone.
import { rowMark, stoppedEarly } from '../shared/agent-map/layers'
import type { ItemMark, MapArea, MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

/** A command an agent started in the background is a part of that agent, never an agent. */
export const isCommand = (n: Pick<Chat, 'helper'>) => n.helper === 'Process'

const alive = (board: Board, id?: string) =>
  id ? board.nodes.find((n) => n.id === id && !n.archived && !n.removed) : undefined

/** Under `top`, at any depth, or `top` itself. */
export function under(board: Board, n: Chat | undefined, top: string) {
  for (let i = 0; n && i < 16; i++) {
    if (n.id === top) {
      return true
    }
    const { parent }: Chat = n
    n = parent ? board.nodes.find((x) => x.id === parent) : undefined
  }
  return false
}

/** Working now: the agent, or any agent under it. Waiting for the person is not working. */
export function atWork(board: Board, id?: string): boolean {
  const n = alive(board, id)
  return (
    !!n &&
    !isCommand(n) &&
    ((rowMark(n) === 'working' && !n.closing) ||
      (!!n.parent && board.nodes.some((c) => c.parent === n.id && atWork(board, c.id))))
  )
}

const SILENT = 60 * 60000
/**
 * It waits for a command of its own: that is work too, until it hands in. One that wrote nothing
 * for an hour no longer counts.
 */
export function commandRuns(board: Board, n: Chat | undefined, now = Date.now()) {
  return (
    !!n &&
    n.task?.state !== 'handed in' &&
    board.nodes.some(
      (c) =>
        c.parent === n.id &&
        isCommand(c) &&
        c.state === 'Working' &&
        !c.archived &&
        !c.retired &&
        now - (c.heard ?? c.start ?? 0) < SILENT
    )
  )
}
const onIt = (board: Board, n?: Chat) => !!n && (atWork(board, n.id) || commandRuns(board, n))

/**
 * Whose item it is: the helper it was given to while that helper is there, else whoever manages
 * the section now. A replaced, attached or renamed manager so keeps every item.
 */
export function itemOwner(board: Board, area: MapArea, item: MapCheck) {
  const manager = alive(board, area.manager)
  const given = [item.assignee, ...(item.given ?? [])]
    .map((id) => alive(board, id))
    .find((n) => n && (!manager || under(board, n, manager.id)))
  return given ?? manager
}

const assigned = (board: Board, n: Chat, item: MapCheck) =>
  item.given?.includes(n.id) ||
  (item.state === 'doing' &&
    item.assignee === n.id &&
    (!(n.kept || !n.parent) || (n.workingItem ?? latestItem(board, n)) === item.id))

/** Its answer is being read for the list: in a moment the item says what came of the work. */
const beingRead = (board: Board, item: MapCheck) =>
  board.nodes.some((n) => n.reading && !n.removed && !stoppedEarly(n) && assigned(board, n, item))

/** A question box that is answered at once is no news. */
const BOX = 4000
/** Who is on this item and waits for the person in a question box of its own program. */
export const waiter = (board: Board, item: MapCheck) =>
  board.nodes.find(
    (n) =>
      n.question &&
      !!n.askedAt &&
      Date.now() - n.askedAt >= BOX &&
      !n.archived &&
      !n.removed &&
      assigned(board, n, item)
  )

/** A saved checklist without an explicit current item: only one most recent assignment qualifies. */
function latestItem(board: Board, owner: Chat) {
  const choices = board.areas
    .flatMap((area) =>
      area.checks.filter(
        (item) =>
          item.state === 'doing' &&
          !item.ready &&
          !item.paused &&
          itemOwner(board, area, item) === owner
      )
    )
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
  return choices.length === 1 || (choices[0]?.updated ?? 0) > (choices[1]?.updated ?? 0)
    ? choices[0]?.id
    : undefined
}

export function restoreItemWork(board: Board) {
  for (const c of board.areas.flatMap((a) => a.checks)) {
    if (c.state !== 'done' && c.ready && !c.builtIn && !c.release) {
      Object.assign(c, {
        ready: undefined,
        state: 'doing',
        waits: c.waits || c.after || c.question || 'Owner: check reported work',
        revision: c.revision + 1
      })
    }
  }
  for (const n of board.nodes) {
    if ((n.kept || !n.parent) && !n.archived && !n.removed && n.workingItem === undefined) {
      n.workingItem = latestItem(board, n)
    }
  }
}

function ownsWork(board: Board, owner: Chat | undefined, item: MapCheck) {
  if (!owner || owner.archived || owner.removed || owner.retired || owner.closing || owner.held) {
    return false
  }
  if (owner.workingItem !== undefined && (owner.kept || !owner.parent)) {
    return (
      owner.workingItem === item.id &&
      !['Paused', 'Stopped', 'Failed', 'Connection lost', 'Done', 'Waiting for you'].includes(
        owner.state
      ) &&
      !owner.question &&
      !owner.outgoing?.failed
    )
  }
  return (
    latestItem(board, owner) === item.id &&
    (rowMark(owner) === 'working' || commandRuns(board, owner))
  )
}

/** The four marks: worked on now, built and waiting for a check or an update, done, or none of them. */
export function itemMark(board: Board, area: MapArea, item: MapCheck): ItemMark {
  if (item.state === 'done') {
    return 'done'
  }
  if (item.state === 'doing' && item.waits) {
    return 'doing'
  }
  if (item.installedIn) {
    return 'confirm'
  }
  if (item.question || (!item.ready && waiter(board, item))) {
    return 'asks'
  }
  if (item.ready && !beingRead(board, item)) {
    return item.release && item.checked ? 'update' : 'ready'
  }
  const busy =
    givenTo(board, item).some((n) => onIt(board, n)) ||
    beingRead(board, item) ||
    (item.state === 'doing' && !item.paused && ownsWork(board, itemOwner(board, area, item), item))
  return busy ? 'doing' : 'open'
}

/** The helpers started for it that are still there. */
export const givenTo = (board: Board, item: MapCheck) =>
  (item.given ?? []).flatMap((id) => alive(board, id) ?? [])

/** The section's heading spins exactly while someone works in it. */
export const areaAtWork = (board: Board, area: MapArea) =>
  atWork(board, alive(board, area.manager)?.parent ? area.manager : undefined) ||
  area.checks.some((c) => itemMark(board, area, c) === 'doing')

/** The sections an agent answers for: a manager's own, and for the Director those without one. */
export function sections(board: Board, n: Chat) {
  return board.areas.filter((a) =>
    n.parent ? a.manager === n.id : !alive(board, a.manager)?.parent
  )
}
export const todo = (c: MapCheck) => c.id.startsWith('todos-')
const open = (c: MapCheck) => c.state !== 'done' && !c.ready && !c.question && !c.installedIn
export function confirmationOwner(board: Board, item: MapCheck) {
  const area = board.areas.find((a) => a.checks.includes(item))!
  return (
    board.nodes.find((n) => n.id === area.manager && !n.archived && !n.removed) ??
    itemOwner(board, area, item) ??
    board.nodes[0]
  )
}

/** Who looks at finished work next: the one above who did it, as far up as somebody is there. */
export function checker(board: Board, item: MapCheck) {
  if (item.installedIn) {
    return confirmationOwner(board, item)
  }
  let n = board.nodes.find((x) => x.id === item.maker)
  for (let i = 0; n?.parent && i < 16; i++) {
    const above: string = n.parent
    n = board.nodes.find((x) => x.id === above)
    if (alive(board, above)) {
      return n
    }
  }
  return board.nodes[0]
}
/** Finished work this agent is the next to look at. */
export const toCheck = (board: Board, n: Chat) =>
  board.areas
    .flatMap((a) =>
      a.checks.filter(
        (c) =>
          (!c.builtIn && !!c.maker && !!c.waits && c.state !== 'done') ||
          itemMark(board, a, c) === 'confirm' ||
          (itemMark(board, a, c) === 'ready' && !c.builtIn)
      )
    )
    .filter((c) => checker(board, c) === n)
/** What an agent itself still has to do. */
export const openItems = (board: Board, n: Chat) =>
  sections(board, n).flatMap((a) =>
    a.checks.filter((c) => open(c) && (itemOwner(board, a, c) ?? n) === n)
  )
