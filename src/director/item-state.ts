import { readBoardFacts, boardIndex, boardNow } from './board-index'
// Who works on what, read from the board: the marks of the checklist follow from this alone.
import { rowMark } from '../shared/agent-map/layers'
import type { ItemMark, MapArea, MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'
import { waitFor } from './wait-for'

/** Started for one job: not the Director, not a manager, not a row the app only watches. */
export const isHelper = (n: Chat) => !!n.parent && !n.kept && !n.helper && !n.observed

export const isCommand = (n: Pick<Chat, 'helper'>) => n.helper === 'Process'

const alive = (board: Board, id?: string) => boardIndex(board).alive(id)

/** Under `top`, at any depth, or `top` itself. */
export function under(board: Board, n: Chat | undefined, top: string) {
  return readBoardFacts(board, () => {
    for (let i = 0; n && i < 16; i++) {
      if (n.id === top) {
        return true
      }
      const { parent }: Chat = n
      n = parent ? boardIndex(board).byId.get(parent) : undefined
    }
    return false
  })
}

/**
 * The agent itself, or a helper under it that has no row of its own. Its own background command
 * counts only while no helper of its works: beside helpers it is mostly a timer it waits with.
 */
function atOwnRow(board: Board, n: Chat): boolean {
  const helpers = (boardIndex(board).liveChildren.get(n.id) ?? []).filter(
    (c) => !isCommand(c) && atWork(board, c.id)
  )
  return (
    (rowMark(n) === 'working' && !n.closing) ||
    (helpers.length ? helpers.some((c) => !rowOn(board, c)) : commandRuns(board, n))
  )
}

/** Working now: the agent, or any agent under it. Waiting for the person is not working. */
export function atWork(board: Board, id?: string): boolean {
  return readBoardFacts(board, () => {
    const n = alive(board, id)
    return (
      !!n &&
      !isCommand(n) &&
      ((rowMark(n) === 'working' && !n.closing) ||
        (!!n.parent &&
          (boardIndex(board).liveChildren.get(n.id) ?? []).some((c) => atWork(board, c.id))))
    )
  })
}

export const SILENT = 60 * 60000
/**
 * It waits for a command of its own: that is work too, until it hands in. One that wrote nothing
 * for an hour no longer counts.
 */
export function commandRuns(board: Board, n: Chat | undefined, now = boardNow(board)) {
  return readBoardFacts(board, () => {
    return (
      !!n &&
      n.task?.state !== 'handed in' &&
      (boardIndex(board).children.get(n.id) ?? []).some(
        (c) =>
          c.parent === n.id &&
          isCommand(c) &&
          c.state === 'Working' &&
          !c.archived &&
          !c.retired &&
          now - (c.heard ?? c.start ?? 0) < SILENT
      )
    )
  })
}
const onIt = (board: Board, n?: Chat) => !!n && (atWork(board, n.id) || commandRuns(board, n))

/**
 * Whose item it is: the helper it was given to while that helper is there, else whoever manages
 * the section now. A replaced, attached or renamed manager so keeps every item.
 */
export function itemOwner(board: Board, area: MapArea, item: MapCheck) {
  return readBoardFacts(board, () => {
    const index = boardIndex(board)
    const owners = index.owners.get(area) ?? new Map<MapCheck, Chat | undefined>()
    index.owners.set(area, owners)
    if (owners.has(item)) {
      return owners.get(item)
    }
    const manager = alive(board, area.manager)
    // A program's own helper works on the row (workersOf); it never holds it.
    const given = [item.assignee, ...(item.given ?? [])]
      .map((id) => alive(board, id))
      .find((n) => n && !n.observed && (!manager || under(board, n, manager.id)))
    const owner = given ?? manager
    owners.set(item, owner)
    return owner
  })
}

function indexReadyRow(board: Board, n: Chat) {
  return boardIndex(board)
    .rowsByAgent.get(n.id)
    ?.some(
      (row) =>
        row.id === n.workingItem && row.ready && row.state === 'doing' && row.assignee === n.id
    )
}

export function helperOnRow(board: Board, manager: Chat, item: MapCheck) {
  return readBoardFacts(board, () =>
    [...new Set([item.assignee, ...(item.given ?? [])])]
      .map((id) => alive(board, id))
      .filter(
        (n): n is Chat =>
          !!n &&
          n !== manager &&
          !isCommand(n) &&
          under(board, n, manager.id) &&
          (rowOn(board, n) === item.id || (!!item.ready && n.workingItem === item.id)) &&
          onIt(board, n)
      )
  )
}

/**
 * A helper given several rows is on one at a time: the one it was last put on or marked. Saved
 * without that, or that row finished: one of its unfinished rows, one in progress before others.
 */
function rowOn(board: Board, n: Chat) {
  if (n.workingItem !== undefined && (n.kept || !n.parent || indexReadyRow(board, n))) {
    return n.workingItem
  }
  const index = boardIndex(board)
  if (index.rowOn.has(n)) {
    return index.rowOn.get(n)
  }
  const mine = (index.rowsByAgent.get(n.id) ?? []).filter(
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
  const current = (
    mine.find((c) => c.id === n.workingItem) ??
    mine.sort((a, b) => doing(b) - doing(a) || (b.updated ?? 0) - (a.updated ?? 0))[0]
  )?.id
  index.rowOn.set(n, current)
  return current
}

const assigned = (board: Board, n: Chat, item: MapCheck) =>
  n.kept || !n.parent
    ? item.given?.includes(n.id) ||
      (item.state === 'doing' &&
        item.assignee === n.id &&
        (n.workingItem ?? latestItem(board, n)) === item.id)
    : rowOn(board, n) === item.id

const BOX = 4000
/** Who is on this item and waits for the person in a question box of its own program. */
export const waiter = (board: Board, item: MapCheck) =>
  readBoardFacts(board, () =>
    boardIndex(board).asking.find(
      (n) =>
        n.question &&
        !!n.askedAt &&
        boardNow(board) - n.askedAt >= BOX &&
        !n.archived &&
        !n.removed &&
        assigned(board, n, item)
    )
  )

/** A saved checklist without an explicit current item: only one most recent assignment qualifies. */
function latestItem(board: Board, owner: Chat) {
  const index = boardIndex(board)
  if (!index.latestReady) {
    index.latestReady = true
    const choices = new Map<Chat, MapCheck[]>()
    for (const area of board.areas) {
      for (const item of area.checks) {
        if (item.state !== 'doing' || item.ready || item.paused) {
          continue
        }
        const by = itemOwner(board, area, item)
        if (by) {
          const list = choices.get(by) ?? []
          list.push(item)
          choices.set(by, list)
        }
      }
    }
    for (const [by, list] of choices) {
      list.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
      index.latest.set(
        by,
        list.length === 1 || (list[0]?.updated ?? 0) > (list[1]?.updated ?? 0)
          ? list[0]?.id
          : undefined
      )
    }
  }
  return index.latest.get(owner)
}

/** The row an agent is on now, if it has one. A row of the program's own todo tool is none. */
export function currentRow(board: Board, n: Chat): MapCheck | undefined {
  return readBoardFacts(board, () => {
    const id = rowOn(board, n) ?? (n.kept || !n.parent ? latestItem(board, n) : undefined)
    const item = id && board.areas.flatMap((a) => a.checks).find((c) => c.id === id)
    return item && !todo(item) ? item : undefined
  })
}

/**
 * Who works on a row now: whose it is, unless that agent went on to another row while helpers are
 * still on this one, and every linked agent at work on it.
 */
export function workersOf(board: Board, area: MapArea, item: MapCheck): Chat[] {
  return readBoardFacts(board, () => {
    if (item.ready && item.state === 'doing') {
      const worker = alive(board, item.assignee)
      return worker &&
        (worker.workingItem ?? rowOn(board, worker)) === item.id &&
        onIt(board, worker)
        ? [worker]
        : []
    }
    if (itemMark(board, area, item) !== 'doing') {
      return []
    }
    const on = givenTo(board, item).filter((n) => rowOn(board, n) === item.id && onIt(board, n))
    const owner = itemOwner(board, area, item)
    const left = !owner || (on.length > 0 && rowOn(board, owner) !== item.id)
    return [...new Set(left ? on.toReversed() : [owner, ...on])]
  })
}

export function itemWorkPlan(board: Board) {
  return readBoardFacts(board, () =>
    board.nodes
      .filter(
        (n) => (n.kept || !n.parent) && !n.archived && !n.removed && n.workingItem === undefined
      )
      .map((n) => ({ node: n, item: latestItem(board, n) }))
  )
}
export function restoreItemWork(board: Board) {
  const plan = itemWorkPlan(board)
  for (const { node, item } of plan) {
    node.workingItem = item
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
  return readBoardFacts(board, () => {
    const marks = boardIndex(board).marks
    if (marks.has(item)) {
      return marks.get(item)!
    }
    const compute = (): ItemMark => {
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
        givenTo(board, item).some(
          (n) => n.kept && rowOn(board, n) === item.id && atOwnRow(board, n)
        ) ||
        (item.state === 'doing' &&
          !item.paused &&
          ownsWork(board, itemOwner(board, area, item), item))
      return busy ? 'doing' : atRest(item)
    }
    const mark = compute()
    marks.set(item, mark)
    return mark
  })
}

/** Nobody is on it: begun before, or never. */
const atRest = (c: MapCheck): ItemMark =>
  c.started || c.state === 'doing' || c.given?.length ? 'started' : 'open'

export const givenTo = (board: Board, item: MapCheck) =>
  readBoardFacts(board, () => (item.given ?? []).flatMap((id) => alive(board, id) ?? []))

export const areaAtWork = (board: Board, area: MapArea) =>
  readBoardFacts(board, () => area.checks.some((c) => itemMark(board, area, c) === 'doing'))

/** The sections an agent answers for: a manager's own, and for the Director those without one. */
export function sections(board: Board, n: Chat) {
  return readBoardFacts(board, () => {
    return board.areas.filter((a) =>
      n.parent ? a.manager === n.id : !alive(board, a.manager)?.parent
    )
  })
}
export const todo = (c: MapCheck) => c.id.startsWith('todos-')
const open = (c: MapCheck) => c.state !== 'done' && !c.ready && !c.question && !c.installedIn
export function confirmationOwner(board: Board, item: MapCheck) {
  return readBoardFacts(board, () => {
    const area = board.areas.find((a) => a.checks.includes(item))!
    return alive(board, area.manager) ?? itemOwner(board, area, item) ?? board.nodes[0]
  })
}

/** Who looks at finished work next: the one above who did it, as far up as somebody is there. */
export function checker(board: Board, item: MapCheck) {
  return readBoardFacts(board, () => {
    if (item.installedIn) {
      return confirmationOwner(board, item)
    }
    if (item.ready) {
      return board.nodes[0]
    }
    let n = item.maker ? boardIndex(board).byId.get(item.maker) : undefined
    for (let i = 0; n?.parent && i < 16; i++) {
      const above: string = n.parent
      n = boardIndex(board).byId.get(above)
      if (alive(board, above)) {
        return n
      }
    }
    return board.nodes[0]
  })
}
/** What an agent itself still has to do. */
export const openItems = (board: Board, n: Chat) =>
  readBoardFacts(board, () =>
    sections(board, n).flatMap((a) =>
      a.checks.filter((c) => open(c) && (itemOwner(board, a, c) ?? n) === n)
    )
  )
