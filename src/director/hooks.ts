// What the app tells a program through its own hooks: at the start of a turn and after a step. One place, so the session knows one thing to ask.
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
}
export const hooksOf = (view: View, n: Chat, update: () => void = () => undefined) => ({
  settings: () => view.settings,
  ...withCutOff(n, turnHooks(view.board, n, update), update),
  wait: waiter(view.board, n, update, n.folder || view.folder)
})
/** The answer a hook prints: words beside the step, or the step is not allowed. */
export function hookAnswer(hookEventName: string, note: string | { deny: string } | void) {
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
