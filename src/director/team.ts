import { readBoardFacts, boardIndex } from './board-index'
// What every agent of a team really does, in one word each, read from the one record on the
// board. The team command and the note a parent gets (team-note.ts) both take it from here.
import { rowMark, sameName, stepWords, stoppedEarly } from '../shared/agent-map/layers'
import { beginning, lastAnswer, questions } from './answer'
import { itemOwner, openItems, under } from './item-state'
import { healthLine } from './health'
import { batchWorkingHelpers } from './reload-wait'
import { handedIn, isHelper } from './task'
import type { Board, Chat } from './shared'

export type Truth =
  | 'queued'
  | 'working'
  | 'test running'
  | 'background'
  | 'waiting for you'
  | 'stopped before finishing'
  | 'task not confirmed'
  | 'handed in'
  | 'paused'
  | 'at prompt'

export function truth(board: Board, n: Chat): Truth {
  return readBoardFacts(board, () => {
    if (n.question || n.state === 'Waiting for you') {
      return 'waiting for you'
    }
    if (n.task?.waits && !n.held) {
      return 'queued'
    }
    if (stoppedEarly(n)) {
      return 'stopped before finishing'
    }
    if (n.first?.told) {
      return 'task not confirmed'
    }
    if (['Paused', 'Failed', 'Connection lost'].includes(n.state)) {
      return 'paused'
    }
    if (rowMark(n) === 'working' || n.outgoing || n.state === 'Starting') {
      return 'working'
    }
    const step = stepWords(n)
    if (step) {
      return step.mark === 'working' ? 'test running' : 'queued'
    }
    if (batchWorkingHelpers(boardIndex(board), n).length) {
      return 'background'
    }
    return isHelper(n) && handedIn(n) ? 'handed in' : 'at prompt'
  })
}

export const children = (board: Board, n: Chat) =>
  readBoardFacts(board, () =>
    (boardIndex(board).liveChildren.get(n.id) ?? []).filter(
      (c) => !c.archived && !c.removed && !c.helper && !c.observed
    )
  )
export const item = (board: Board, n: Chat) =>
  readBoardFacts(board, () => {
    // A helper answers for no section of its own: its item is the one it was given.
    const list = isHelper(n)
      ? board.areas.flatMap((a) =>
          a.checks.filter((c) => c.state !== 'done' && itemOwner(board, a, c) === n)
        )
      : openItems(board, n)
    return (
      list.find((c) => c.id === n.workingItem) ??
      list.find((c) => c.state === 'doing') ??
      list[0]
    )?.text
  })
/** What it runs by itself while its own turn is over. */
export const doing = (board: Board, n: Chat) =>
  readBoardFacts(board, () =>
    truth(board, n) === 'background'
      ? batchWorkingHelpers(boardIndex(board), n)
          .map((x) => x.name)
          .join(', ')
      : (stoppedEarly(n) ?? stepWords(n)?.line ?? n.line)
  )

const iso = (t?: number) => (t ? new Date(t).toISOString() : undefined)

/** The whole team of one agent, from the record as it is now: `director orchestration team`. */
export function teamList(board: Board, top: Chat) {
  return readBoardFacts(board, () => {
    const below = (n: Chat): Chat[] => children(board, n).flatMap((c) => [c, ...below(c)])
    return below(top).map((n) => ({
      id: n.id,
      name: n.name,
      parent: boardIndex(board).byId.get(n.parent ?? '')?.name,
      state: truth(board, n),
      doing: doing(board, n),
      health: healthLine(n) || undefined,
      ...(n.task?.waits && !n.held && { waiting: n.task.waits }),
      since: iso(n.task?.waits?.since ?? n.workingSince ?? n.idleSince ?? n.end ?? n.start),
      result: n.result && beginning(n.result.text),
      lastStep: n.messages.findLast((m) => m.tool)?.text?.slice(0, 160),
      item: item(board, n),
      task: isHelper(n) ? (n.task?.state ?? 'open') : undefined,
      helpers: children(board, n).length
    }))
  })
}

/** One agent under `top` with its whole last answer: `director orchestration team --name X`. */
export async function teamOne(board: Board, top: Chat, name: string, folder: string) {
  const below = board.nodes.filter(
    (c) => !c.helper && !c.observed && (c.id === name || sameName(c.name, name)) && c !== top
  )
  // One that handed in and closed, or was removed, is still found: a notice may name it. Of two with
  // a name the one that is there, then the one that handed in.
  const mine = readBoardFacts(board, () => below.filter((c) => under(board, c, top.id)))
  const n = mine.findLast((c) => !c.archived) ?? mine.findLast((c) => !c.removed) ?? mine.at(-1)
  if (!n) {
    throw new Error('No agent of your team has that name. See them all: team --json')
  }
  const last = await lastAnswer(n, n.folder || folder)
  const before = (n.answers ?? []).filter((a) => !a.seen?.includes(top.id))
  for (const a of [...before, ...(n.result ? [n.result] : [])]) {
    if (!a.seen?.includes(top.id)) {
      a.seen = [...(a.seen ?? []), top.id]
    }
  }
  return readBoardFacts(board, () => ({
    name: n.name,
    parent: boardIndex(board).byId.get(n.parent ?? '')?.name,
    // Codex takes a message for a chat by this: codex queue --thread.
    ...(n.agent === 'codex' && n.conversation && { thread: n.conversation }),
    state: n.archived ? 'closed' : truth(board, n),
    doing: n.archived ? undefined : doing(board, n),
    health: healthLine(n) || undefined,
    since: iso(n.workingSince ?? n.idleSince ?? n.end ?? n.start),
    item: item(board, n),
    task: isHelper(n) ? (n.task?.state ?? 'open') : undefined,
    result: last && { at: iso(last.at), questions: questions(last.text).length, answer: last.text },
    // Those not read before, oldest first; with --name each can be read in full.
    ...(before.length && { earlier: before.map((a) => ({ at: iso(a.at), answer: a.text })) }),
    helpers: children(board, n).map((c) => ({
      name: c.name,
      state: truth(board, c),
      result: c.result && beginning(c.result.text)
    }))
  }))
}

export const short = (text = '', size = 90) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > size ? `${line.slice(0, size)}…` : line
}
export const TROUBLE = new Set<Truth>([
  'stopped before finishing',
  'task not confirmed',
  'waiting for you'
])
