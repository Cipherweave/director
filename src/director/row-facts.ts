// Two facts beside the line a manager wrote on a row: who works on it now, and when one of its helpers
// last started, stopped working, was interrupted or came back.
// An agent that rests has not said that its job is finished: that word is for whoever looks at it.
// Only read from the agents and only shown: no state of a row changes here, and nobody is told.
import type { MapArea, MapCheck } from '../shared/agent-map/types'
import { rowMark } from '../shared/agent-map/layers'
import { called } from '../shared/agent-map/names'
import { boardIndex, readBoardFacts } from './board-index'
import { atWork, commandRuns, isCommand, todo, workersOf } from './item-state'
import type { Board, Chat } from './shared'

/** A pause between two steps is no news: a change counts once it has stood so long. */
export const STANDS = 4000
/** A line written with the start of a helper is often a moment older than the start itself. */
const SAME_STEP = 2 * 60000
const ENDED = ['Paused', 'Stopped', 'Failed', 'Connection lost']
type Pending = { on: boolean; at: number }

/** Changes under way, per row and helper. Lost with the app, which is right: then they are read anew. */
const pending = new WeakMap<Board, Map<string, Pending>>()

/** Agents under a manager, also those the programs started themselves; no plain commands. */
const counts = (n: Chat | undefined): n is Chat => !!n?.parent && !n.kept && !isCommand(n)
const onRow = (n: Chat, item: MapCheck) => !n.workingItem || n.workingItem === item.id
const works = (board: Board, n: Chat) =>
  !n.archived &&
  !n.removed &&
  !n.held &&
  // Who waits for an answer of the person is still at it: that is neither an end nor a new start.
  (atWork(board, n.id) || commandRuns(board, n) || !!n.question || n.state === 'Waiting for you')

const broke = (n: Chat) => !!(n.cut || n.held || n.broken || n.trouble || ENDED.includes(n.state))

/** As the app starts: whoever was at work on a row when it ended was cut off at that moment. */
export function cutByClose(board: Board, closed = Date.now()) {
  for (const item of board.areas.flatMap((a) => a.checks)) {
    for (const p of Object.values(item.people ?? {}).filter((x) => x.on)) {
      p.on = false
      item.last = { who: p.name, what: 'was interrupted', at: closed }
    }
  }
}

/** Compares the helpers of each open row with what stood there before. True when a row has news. */
export function watchRows(board: Board, now = Date.now()) {
  let news = false
  const waiting = pending.get(board) ?? new Map<string, Pending>()
  pending.set(board, waiting)
  readBoardFacts(board, () => {
    const { byId } = boardIndex(board)
    for (const item of board.areas.flatMap((a) => a.checks)) {
      if (item.state === 'done' || todo(item) || !(item.given?.length || item.people)) {
        continue
      }
      const ids = new Set([...(item.given ?? []), ...Object.keys(item.people ?? {})])
      for (const id of ids) {
        const n = byId.get(id)
        const before = item.people?.[id]
        if (n ? !counts(n) || !onRow(n, item) : before === undefined) {
          // It went on to another row: no news for this one.
          waiting.delete(`${item.id} ${id}`)
          if (before !== undefined) {
            delete item.people![id]
            news = true
          }
          continue
        }
        const on = !!n && works(board, n)
        const key = `${item.id} ${id}`
        if (on === !!before?.on) {
          waiting.delete(key)
          continue
        }
        const since = waiting.get(key)
        if (!since || since.on !== on) {
          waiting.set(key, { on, at: now })
          continue
        }
        if (now - since.at < STANDS) {
          continue
        }
        waiting.delete(key)
        const what = on
          ? before
            ? 'came back'
            : 'started'
          : n && broke(n)
            ? 'was interrupted'
            : 'stopped working'
        const at = what === 'started' ? (n?.start ?? 0) : 0
        const who = n ? called(n) : (before?.name ?? 'A helper')
        item.people = { ...item.people, [id]: { on, name: who } }
        item.last = { who, what, at: at || since.at }
        news = true
      }
    }
  })
  return news
}

/** Whether something happened on the row after its line was written. */
export function lineIsOld(item: MapCheck) {
  const { last } = item
  const said = item.said ?? item.marked
  return (
    !!item.progress &&
    !!said &&
    !!last &&
    item.state !== 'done' &&
    last.at > said + (last.what === 'started' ? SAME_STEP : 0)
  )
}

/** The helpers at work on it now, and its manager when that one works on it itself. */
export function namesNow(board: Board, area: MapArea, item: MapCheck) {
  return readBoardFacts(board, () => {
    if (item.state === 'done' || todo(item)) {
      return []
    }
    const { byId } = boardIndex(board)
    const helpers = (item.given ?? [])
      .map((id) => byId.get(id))
      .filter((n) => counts(n) && onRow(n, item) && works(board, n)) as Chat[]
    // Whoever keeps the row counts only for its own work on it, not for that of its helpers.
    const keeper = board.nodes.find(
      (n) => n.id === area.manager && n.parent && n.workingItem === item.id && !n.archived
    )
    const own = [...new Set([keeper, ...workersOf(board, area, item)])].filter(
      (n): n is Chat =>
        !!n && (rowMark(n) === 'working' || (!helpers.length && commandRuns(board, n)))
    )
    return [...new Set([...helpers, ...own].map((n) => called(n)))]
  })
}
