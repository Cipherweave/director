// Who works on what, read from the board: the marks of the checklist follow from this alone.
import { rowMark } from '../../shared/agent-map/layers'
import type { ItemMark, MapArea, MapCheck } from '../../shared/agent-map/types'
import type { Board, Chat } from '../shared'
import { waitFor } from '../wait-for'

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

/**
 * The agent itself, or a helper under it that has no row of its own. Its own background command
 * counts only while no helper of its works: beside helpers it is mostly a timer it waits with.
 */
function atOwnRow(board: Board, n: Chat): boolean {
  const helpers = board.nodes.filter(
    (c) => c.parent === n.id && !isCommand(c) && atWork(board, c.id)
  )
  return (
    (rowMark(n) === 'working' && !n.closing) ||
    (helpers.length ? helpers.some((c) => !rowOn(board, c)) : commandRuns(board, n))
  )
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

/**
 * A helper given several rows is on one at a time: the one it was last put on or marked. Saved
 * without that, or that row finished: one of its unfinished rows, one in progress before others.
 */
function rowOn(board: Board, n: Chat) {
  if ((n.kept || !n.parent) && n.workingItem !== undefined) {
    return n.workingItem
  }
  const mine = board.areas
    .flatMap((a) => a.checks)
    .filter(
      (c) =>
        (c.given?.includes(n.id) || (c.state === 'doing' && c.assignee === n.id)) &&
        c.state !== 'done' &&
        !c.ready &&
        !c.paused &&
        !(
          c.state === 'doing' &&
          c.waits &&
          ['person', 'agent', 'time'].includes(waitFor(board, c.waits)!)
        )
    )
  const doing = (c: MapCheck) => Number(c.state === 'doing')
  return (
    mine.find((c) => c.id === n.workingItem) ??
    mine.sort((a, b) => doing(b) - doing(a) || (b.updated ?? 0) - (a.updated ?? 0))[0]
  )?.id
}

/** Who works on a row now; a holder that went on to another row counts only while nobody else is on it. */
export function workersOf(board: Board, area: MapArea, item: MapCheck): Chat[] {
  if (itemMark(board, area, item) !== 'doing') {
    return []
  }
  const on = givenTo(board, item).filter((n) => rowOn(board, n) === item.id && onIt(board, n))
  const owner = itemOwner(board, area, item)
  const left = !owner || (on.length > 0 && rowOn(board, owner) !== item.id)
  return [...new Set(left ? on.toReversed() : [owner, ...on])]
}

const assigned = (board: Board, n: Chat, item: MapCheck) =>
  n.kept || !n.parent
    ? item.given?.includes(n.id) ||
      (item.state === 'doing' &&
        item.assignee === n.id &&
        (n.workingItem ?? latestItem(board, n)) === item.id)
    : rowOn(board, n) === item.id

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
  for (const n of board.nodes) {
    if ((n.kept || !n.parent) && !n.archived && !n.removed && n.workingItem === undefined) {
      n.workingItem = latestItem(board, n)
    }
  }
}

function ownsWork(board: Board, owner: Chat | undefined, item: MapCheck) {
  // The Director is always busy talking with the person: that is no work on its items.
  if (
    !owner ||
    !owner.parent ||
    owner.archived ||
    owner.removed ||
    owner.retired ||
    owner.closing ||
    owner.held
  ) {
    return false
  }
  if (owner.workingItem !== undefined && (owner.kept || !owner.parent)) {
    return (
      owner.workingItem === item.id &&
      // Naming the item is not working on it: the manager, a helper without a row of its own, or
      // a command it waits for has to be at work.
      atOwnRow(board, owner) &&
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
  if (item.failed) {
    return 'failed'
  }
  if (item.waits && (item.ready || item.state === 'doing')) {
    const who = waitFor(board, item.waits)
    if (who === 'person') {
      return 'asks'
    }
    if (!item.ready && (who === 'agent' || who === 'time')) {
      return atRest(item)
    }
    // Any other words are no status: the spinner comes only from an agent at work (below).
  }
  if (item.installedIn) {
    return 'confirm'
  }
  if (item.question || (!item.ready && waiter(board, item))) {
    return 'asks'
  }
  if (item.ready) {
    return item.release && item.checked ? 'update' : 'ready'
  }
  const manager = alive(board, area.manager)
  const helperOnIt = [item.assignee, ...(item.given ?? [])]
    .map((id) => alive(board, id))
    .some(
      (n) =>
        !!n?.parent &&
        !n.kept &&
        (item.given?.includes(n.id) || !manager || under(board, n, manager.id)) &&
        !item.paused &&
        rowOn(board, n) === item.id &&
        onIt(board, n)
    )
  const busy =
    helperOnIt ||
    givenTo(board, item).some((n) => n.kept && rowOn(board, n) === item.id && atOwnRow(board, n)) ||
    (item.state === 'doing' && !item.paused && ownsWork(board, itemOwner(board, area, item), item))
  return busy ? 'doing' : atRest(item)
}

/** Nobody is on it: begun before, or never. */
const atRest = (c: MapCheck): ItemMark =>
  c.started || c.state === 'doing' || c.given?.length ? 'started' : 'open'

/** The helpers started for it that are still there. */
export const givenTo = (board: Board, item: MapCheck) =>
  (item.given ?? []).flatMap((id) => alive(board, id) ?? [])

/** The section's heading spins exactly while a row of its own spins. */
export const areaAtWork = (board: Board, area: MapArea) =>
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
  if (item.ready) {
    return board.nodes[0]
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
        (c) => itemMark(board, a, c) === 'confirm' || itemMark(board, a, c) === 'ready'
      )
    )
    .filter((c) => checker(board, c) === n)
/** What an agent itself still has to do. */
export const openItems = (board: Board, n: Chat) =>
  sections(board, n).flatMap((a) =>
    a.checks.filter((c) => open(c) && (itemOwner(board, a, c) ?? n) === n)
  )
