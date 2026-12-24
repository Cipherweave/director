// A helper is started with a task, and the task is open until it is handed in or someone closes
// it. The end of a turn says nothing about that: a program that waits for its own check ends its
// turn too. What runs is read from the board, never from what an agent said earlier.
import { keepHandedIn } from './answer'
import { HAND_IN } from '../shared/agent-map/checklist-words'
import { isCommand, SILENT } from './item-state'
import { workingHelpers } from './reload-wait'
import type { Board, Chat, View } from './shared'

/** Rows of background tasks appear within two checks after the last step: decide after that. */
export const SETTLE = 6000
export { HAND_IN }

/** Started for one job: not the Director, not a manager, not a row the app only watches. */
export const isHelper = (n: Chat) => !!n.parent && !n.kept && !n.helper && !n.observed

/** Its result was given. A row says nothing about that: one agent may hold several. */
export function handedIn(n: Chat) {
  return n.task?.state === 'handed in'
}

/** The end of a turn is not the end of the task: `atPrompt` decides later what it means. */
export function turnEnded(
  board: Board,
  n: Chat,
  trouble?: string,
  tell?: (n: Chat, text: string) => void
) {
  n.state = isHelper(n) && handedIn(n) ? 'Done' : 'Idle'
  n.end = Date.now()
  if (trouble) {
    n.trouble = n.line = trouble
    if (n.task) {
      // Asking it again would only meet the same wall: its parent decides.
      n.task.asked = n.end
    }
    tell?.(n, `stopped before finishing. ${trouble}.`)
  }
}

/** Something of it goes on by itself: a background task, a heavy step, an agent under it, a message, a timer. */
export function running(view: Pick<View, 'board'>, n: Chat) {
  return (
    workingHelpers(view.board.nodes, n).length > 0 ||
    view.board.nodes.some((c) => c.parent === n.id && isHelper(c) && !c.archived && !c.retired) ||
    !!n.step ||
    !!n.stepEnds?.length ||
    !!n.queued?.length ||
    !!n.sent?.length ||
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
  if (handedIn(n)) {
    // Closing it would end sub agents of its own that still work. A command left behind may never
    // end, and the end of a sub agent may never be told: neither holds it for ever.
    const own = now - n.end < SILENT ? workingHelpers(view.board.nodes, n) : []
    return own.some((c) => !isCommand(c)) ||
      view.board.nodes.some((c) => c.parent === n.id && isHelper(c) && !c.archived)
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

export function handIn(n: Chat, result: string, evidence?: { build: string; proof: string }) {
  if (!n.parent || n.helper || n.observed) {
    throw new Error('Only a manager or helper can hand in work.')
  }
  n.reminder = undefined
  // A manager's report without a build is its ordinary answer.
  if (n.kept && !evidence) {
    return { handedIn: true }
  }
  // The manager reads this and sets its row: the commit and the test go with the words.
  const said = evidence
    ? `${result}\n${[evidence.build && `Built in ${evidence.build}.`, evidence.proof && `Passed: ${evidence.proof}`].filter(Boolean).join(' ')}`
    : result
  keepHandedIn(n, said)
  if (!n.kept) {
    n.task = { ...n.task, state: 'handed in', at: Date.now(), result: said.trim().slice(0, 4000) }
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
