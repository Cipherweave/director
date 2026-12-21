// A helper that goes from step to step is at rest for a blink only, too short to be found by looking
// every ten seconds. So the watch names who is due to rest, and that one is stopped here, at the
// moment its next step would begin: the last step is finished and this one never ran.
import type { Note } from './edits'
import type { Hook } from './program-events'
import { teamOf } from './preferences'
import { running } from './task'
import type { Hold } from './tight'
import type { Chat, View } from './shared'

/** The watch looks again before this is over; a name older than that says nothing. */
const FRESH = 15000
/** The answer reaches the program before its terminal closes. */
const ANSWERED = 300

type Due = { hold: Hold; take: () => void; close: () => void; taken?: boolean }
const due = new Map<string, Due>()

/** The whole list, as of this look: who is not named any more goes on. */
export function setDue(list: Omit<Due, 'taken'>[]) {
  for (const [id, d] of due) {
    if (!d.taken) {
      due.delete(id)
    }
  }
  for (const d of list) {
    due.set(d.hold.id, d)
  }
}

/** Asked before a step, with the number of steps that run beside it. */
export function beforeStep(view: View, n: Chat, f: Hook, others: number, now = Date.now()) {
  const d = due.get(n.id)
  if (!d) {
    return
  }
  if (!d.taken) {
    if (
      f.agent_id ||
      others ||
      now - d.hold.at > FRESH ||
      teamOf(view.settings).mode !== 'automatic' ||
      n.question ||
      n.tasks ||
      running(view, n)
    ) {
      return
    }
    d.taken = true
    if (d.hold.why === 'memory') {
      // One at a time: the others are asked again at a later look, if it is still needed.
      for (const [id, x] of due) {
        if (!x.taken && x.hold.why === 'memory') {
          due.delete(id)
        }
      }
    }
    d.take()
    setTimeout(() => {
      due.delete(n.id)
      d.close()
    }, ANSWERED)
  }
  const deny = `${d.hold.words}. This step did not run. Director lets you go on by itself later.`
  return { deny } satisfies Note
}
