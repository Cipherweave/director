// A helper is started with a task, and the task is open until it is handed in or someone closes
// it. The end of a turn says nothing about that: a program that waits for its own check ends its
// turn too. What runs is read from the board, never from what an agent said earlier.
import { keepHandedIn } from './answer'
import { isCommand, SILENT } from './item-state'
import { workingHelpers } from './reload-wait'
import type { Chat, View } from './shared'

/** Started for one job: not the Director, not a manager, not a row the app only watches. */
export const isHelper = (n: Chat) => !!n.parent && !n.kept && !n.helper && !n.observed

/** Its result was given. A row says nothing about that: one agent may hold several. */
export function handedIn(n: Chat) {
  return n.task?.state === 'handed in'
}

/** The end of a turn is not the end of the task: `atPrompt` decides later what it means. */
export function turnEnded(n: Chat, trouble?: string) {
  n.state = isHelper(n) && handedIn(n) ? 'Done' : 'Idle'
  n.end = Date.now()
  if (trouble) {
    n.trouble = n.line = trouble
  }
}

/** A helper that said itself that it is finished (worker-done) and rests: its program may be closed. */
export function mayClose(view: View, n: Chat, now: number) {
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
    (n.interactive && !n.ready) ||
    !handedIn(n)
  ) {
    return false
  }
  // Closing it would end sub agents of its own that still work. A command left behind may never
  // end, and the end of a sub agent may never be told: neither holds it for ever.
  const own = now - n.end < SILENT ? workingHelpers(view.board.nodes, n) : []
  return !(
    own.some((c) => !isCommand(c)) ||
    view.board.nodes.some((c) => c.parent === n.id && isHelper(c) && !c.archived)
  )
}

export function handIn(n: Chat, result: string, evidence?: { build: string; proof: string }) {
  if (!n.parent || n.helper || n.observed) {
    throw new Error('Only a manager or helper can hand in work.')
  }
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

/** New words of the person: the job goes on. */
export function reopen(n: Chat) {
  if (n.kept && n.result?.handed) {
    n.result.handed = undefined
  }
  if (n.task) {
    n.task = {
      ...n.task,
      state: 'open',
      result: undefined
    }
  }
}

export function closeFinished(view: View, now: number, close: (n: Chat) => void) {
  // A copy: closing one changes the board.
  for (const n of view.board.nodes.slice()) {
    if (mayClose(view, n, now)) {
      close(n)
    }
  }
}
