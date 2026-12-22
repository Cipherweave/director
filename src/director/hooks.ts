// What the app tells a program through its own hooks: at the start of a turn, after a step, and
// before an edit. One place, so the session knows one thing to ask.
import { beforeStep } from './between'
import { beforeEdit, beside, dropCall, noteCall, type Note } from './edits'
import type { Hook } from './program-events'
import { turnHooks } from './turn-hooks'
import { withCutOff } from './cut-off'
import { waiter, type Waited } from './waiter'
import type { Chat, View } from './shared'

export type Turns = {
  settings?: () => View['settings']
  start: (f: Hook) => string | undefined
  step: (f: Hook) => string | undefined
  end?: () => void
  wait?: (f: Hook) => Promise<Waited>
  note?: (f: Hook) => void
  edit?: (f: Hook) => Note | undefined | Promise<Note | undefined>
}
export const hooksOf = (view: View, n: Chat, update: () => void = () => undefined) => ({
  settings: () => view.settings,
  ...withCutOff(n, turnHooks(view.board, n, update), update),
  note: (f: Hook) => noteCall(n, f),
  wait: waiter(view.board, n, update, n.folder || view.folder),
  edit: (f: Hook) => {
    const rest = beforeStep(view, n, f, beside(n, f))
    if (rest) {
      dropCall(n, f)
    }
    return rest ?? beforeEdit(view, n, f)
  }
})
/** The answer a hook prints: words beside the step, or the step is not allowed. */
export function hookAnswer(hookEventName: string, note: Note | void) {
  if (!note) {
    return
  }
  return {
    hookSpecificOutput:
      typeof note === 'string'
        ? { hookEventName, additionalContext: note }
        : { hookEventName, permissionDecision: 'deny', permissionDecisionReason: note.deny }
  }
}
