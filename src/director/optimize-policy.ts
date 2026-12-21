import type { Chat, Command, View } from './shared'
import { atPrompt, running } from './task'
import { trimPossible, type Plan } from './optimize-report'
export function finishedHelper(view: View, n: Chat) {
  return (
    !!n.session &&
    !n.tasks &&
    !n.writing &&
    !n.pending &&
    n.id !== view.selected &&
    n.state === 'Done' &&
    n.task?.state !== 'open' &&
    !n.reading &&
    !n.first &&
    !n.trouble &&
    !n.reloading &&
    !n.removed &&
    !running(view, n) &&
    atPrompt(view, n, Date.now()) === 'close'
  )
}

export function approval(plan: Plan, c: Command) {
  const before = plan.readings[2]
  if (!before || !plan.ready || plan.done || plan.id !== c.id) {
    return
  }
  if (c.action === 'approve' && plan.eligible.length) {
    return 'helpers'
  }
  if (c.action === 'removeUpdates' && plan.cleanup) {
    return 'updates'
  }
  if (c.action === 'trimUbuntu' && c.text === 'yes' && trimPossible(before)) {
    return 'trim'
  }
}
