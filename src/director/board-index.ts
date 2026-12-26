import { job } from './job-marks'
import type { ItemMark, MapArea, MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

/** It gave an answer that waits for a turn of the one above, who has not read it yet. */
const waited = (n: Chat, parent: string) =>
  [...(n.answers ?? []), n.result].some((a) => a?.alone && a.text && !a.seen?.includes(parent))

export class BoardIndex {
  readonly now = Date.now()
  readonly aliveById = new Map<string, Chat>()
  readonly rowOn = new Map<Chat, string | undefined>()
  readonly rowsByAgent = new Map<string, MapCheck[]>()
  readonly byId = new Map<string, Chat>()
  /** Under each agent whoever is not put away; one that was removed may still run a command. */
  readonly children = new Map<string, Chat[]>()
  /** Whoever has or had an agent of its own under it. */
  readonly parents = new Set<string>()
  readonly active: Chat[] = []
  /** The helpers inside a chat that are at work. */
  readonly helping: Chat[] = []
  readonly observed: Chat[] = []
  /** Whoever has the id of one before it. */
  readonly twice: Chat[] = []
  readonly liveChildren = new Map<string, Chat[]>()
  readonly archivedResults = new Map<string, Chat[]>()
  readonly asking: Chat[] = []
  readonly owners = new Map<MapArea, Map<MapCheck, Chat | undefined>>()
  readonly marks = new Map<MapCheck, ItemMark>()
  readonly working = new Map<string, boolean>()
  readonly latest = new Map<Chat, string | undefined>()
  latestReady = false
  readonly ancestors = new Map<Chat, Map<string, boolean>>()
  constructor(readonly board: Board) {
    for (const n of board.nodes) {
      const { parent } = n
      if (!this.byId.has(n.id)) {
        this.byId.set(n.id, n)
      } else {
        this.twice.push(n)
      }
      if (n.observed) {
        this.observed.push(n)
      }
      if (n.observed && n.state === 'Working' && !n.archived && !n.retired) {
        this.helping.push(n)
      }
      if (parent && !n.helper && !n.observed && !n.removed) {
        this.parents.add(parent)
      }
      if (parent && !n.archived && !n.removed) {
        const live = this.liveChildren.get(parent) ?? []
        live.push(n)
        this.liveChildren.set(parent, live)
      }
      if (
        parent &&
        n.archived &&
        n.result &&
        // Stopped, paused or failed it stays listed until its hand-in is told: it may be held.
        ((!n.removed &&
          (n.state === 'Done' ||
            (!!n.result.handed &&
              n.result.finishedAt !== undefined &&
              !n.result.seen?.includes(parent) &&
              !n.result.finishedSeen?.includes(parent)))) ||
          // So does one whose answer still waited (team-note.ts), also when it was removed.
          waited(n, parent)) &&
        !n.helper &&
        !n.observed
      ) {
        const results = this.archivedResults.get(parent) ?? []
        results.push(n)
        this.archivedResults.set(parent, results)
      }
      if (parent && !n.archived) {
        const children = this.children.get(parent) ?? []
        children.push(n)
        this.children.set(parent, children)
      }
      if (!n.archived && !n.removed) {
        if (!this.aliveById.has(n.id)) {
          this.aliveById.set(n.id, n)
        }
        this.active.push(n)
        if (n.question && n.askedAt) {
          this.asking.push(n)
        }
      }
    }
    for (const area of board.areas ?? []) {
      for (const item of area.checks) {
        const ids = new Set([
          ...(item.given ?? []),
          ...(item.state === 'doing' && item.assignee ? [item.assignee] : [])
        ])
        for (const id of ids) {
          const rows = this.rowsByAgent.get(id) ?? []
          rows.push(item)
          this.rowsByAgent.set(id, rows)
        }
      }
    }
  }
  alive(id?: string) {
    return id ? this.aliveById.get(id) : undefined
  }
}

const reading = new WeakMap<Board, BoardIndex>()
/** Arbitrary callbacks may write: each reader inside them starts its own fresh batch. */
export function readBoard<T>(_board: Board, read: () => T): T {
  return read()
}
/** Mutable IPC copies are never kept between batches. */
export function rememberSnapshot(_board: Board) {
  return false
}
/** The index of the batch that is being read now, if any. */
export const readingIndex = (board: Board) => reading.get(board)
export const boardNow = (board: Board) => reading.get(board)?.now ?? Date.now()
/** One synchronous read batch shares its index; mutations between batches cannot leave stale facts. */
export function readBoardFacts<T>(board: Board, read: (index: BoardIndex) => T): T {
  const current = reading.get(board)
  if (current) {
    return read(current)
  }
  const index = job('index', () => new BoardIndex(board))
  // Marks depend on time (question boxes and silent commands); refresh them each read batch.
  index.marks.clear()
  index.working.clear()
  index.rowOn.clear()
  reading.set(board, index)
  try {
    return read(index)
  } finally {
    reading.delete(board)
  }
}
export const boardIndex = (board: Board) =>
  reading.get(board) ?? job('index', () => new BoardIndex(board))
