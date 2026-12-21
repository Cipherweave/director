// A helper is started with a task, and the task is open until it is handed in or someone closes
// it. The end of a turn says nothing about that: a program that waits for its own check ends its
// turn too. What runs is read from the board, never from what an agent said earlier.
import { keepHandedIn, toRead } from './answer'
import { workingHelpers } from './reload-wait'
import { givenTo } from './item-state'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat, View } from './shared'

/** Rows of background tasks appear within two checks after the last step: decide after that. */
export const SETTLE = 6000
export const HAND_IN = 'director orchestration worker-done --result "what you did and found"'

/** Started for one job: not the Director, not a manager, not a row the app only watches. */
export const isHelper = (n: Chat) => !!n.parent && !n.kept && !n.helper && !n.observed

const isFor = (c: MapCheck, n: Chat) => c.assignee === n.id || !!c.given?.includes(n.id)

/** Its result was given, or its own item was marked finished (or finished except for a check). */
export function handedIn(board: Board, n: Chat) {
  return (
    n.task?.state === 'handed in' ||
    board.areas.some((a) => a.checks.some((c) => isFor(c, n) && (c.state === 'done' || c.ready)))
  )
}

/** The end of a turn is not the end of the task: `atPrompt` decides later what it means. */
export function turnEnded(
  board: Board,
  n: Chat,
  trouble?: string,
  tell?: (n: Chat, text: string) => void
) {
  n.state = isHelper(n) && handedIn(board, n) ? 'Done' : 'Idle'
  n.end = Date.now()
  toRead(n)
  if (trouble) {
    n.trouble = n.line = trouble
    if (n.task) {
      // Asking it again would only meet the same wall: its parent decides.
      n.task.asked = n.end
    }
    tell?.(n, `stopped before finishing. ${trouble}.`)
  }
}

/** Something of it goes on by itself: a background task, an agent under it, a message, a timer. */
export function running(view: Pick<View, 'board'>, n: Chat) {
  return (
    workingHelpers(view.board.nodes, n).length > 0 ||
    view.board.nodes.some((c) => c.parent === n.id && isHelper(c) && !c.archived && !c.retired) ||
    !!n.queued?.length ||
    !!n.outgoing ||
    !!n.wake
  )
}

export type Verdict = 'close' | 'ask' | undefined
/** What to do with a helper that is at its prompt. */
export function atPrompt(view: View, n: Chat, now: number): Verdict {
  if (
    n.reloading ||
    n.reloadWhenFree ||
    !isHelper(n) ||
    n.archived ||
    n.retired ||
    n.closing ||
    n.question ||
    n.restored ||
    n.held ||
    !n.completedTurn ||
    !n.end ||
    !['Idle', 'Done'].includes(n.state) ||
    (n.interactive && !n.ready)
  ) {
    return
  }
  if (handedIn(view.board, n)) {
    return view.board.nodes.some((c) => c.parent === n.id && isHelper(c) && !c.archived)
      ? undefined
      : 'close'
  }
  if (running(view, n) || now - n.end < SETTLE) {
    return
  }
  // Asked once. What it answers reaches its parent like every answer.
  return n.task?.asked ? undefined : 'ask'
}

export const ASK = `Your task is still open and nothing of yours is running. Finished: ${HAND_IN}. Not finished: go on with it.`

export function handIn(board: Board, n: Chat, result: string) {
  if (!n.parent || n.helper || n.observed) {
    throw new Error('Only a manager or helper can hand in work.')
  }
  n.reminder = undefined
  // A manager's report says nothing about which of its section's items were completed.
  if (n.kept) {
    return { handedIn: true }
  }
  keepHandedIn(n, result)
  toRead(n)
  n.task = { ...n.task, state: 'handed in', at: Date.now(), result: result.trim().slice(0, 4000) }
  // A report is not build or test evidence; its owner still checks it.
  for (const c of board.areas.flatMap((a) => a.checks)) {
    // With several helpers, review begins when the last one hands in.
    const others = givenTo(board, c).filter((x) => x !== n && x.task?.state !== 'handed in')
    if (isFor(c, n) && c.state !== 'done' && !c.builtIn && !others.length) {
      Object.assign(c, {
        state: 'doing',
        ready: undefined,
        waits: c.waits || c.after || c.question || 'Owner: check reported work',
        maker: n.id,
        updated: n.result?.at ?? Date.now(),
        revision: c.revision + 1
      })
    }
  }
  return { handedIn: true }
}

/** New words from its parent or the person: the job goes on, and is asked about afresh. */
export function reopen(n: Chat, from: string) {
  if (n.kept && n.result?.handed && from !== 'Director app') {
    n.result.handed = undefined
  }
  if (n.task && from !== 'Director app') {
    n.task = {
      ...n.task,
      state: 'open',
      files: undefined,
      result: undefined,
      asked: undefined
    }
  }
}

export function settleTasks(
  view: View,
  now: number,
  act: { close: (n: Chat) => void; ask: (n: Chat) => void }
) {
  // A copy: closing one changes the board.
  for (const n of view.board.nodes.slice()) {
    const what = atPrompt(view, n, now)
    if (what === 'ask') {
      n.task = { state: 'open', at: n.start, ...n.task, asked: now }
    }
    if (what) {
      act[what](n)
    }
  }
}
