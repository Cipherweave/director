import type { Chat, Command, View } from './shared'
import { mayClose } from './task'
import { trimPossible, type Plan } from './optimize-report'
export function finishedHelper(view: View, n: Chat) {
  const now = Date.now()
  return (
    !!n.session &&
    !n.tasks &&
    !n.writing &&
    !n.pending &&
    n.id !== view.selected &&
    n.state === 'Done' &&
    !n.first &&
    !n.trouble &&
    !n.removed &&
    !n.step &&
    !n.queued?.length &&
    !n.outgoing &&
    !!n.end &&
    n.end <= now &&
    mayClose(view, n, now) &&
    !view.board.nodes.some((c) => c.parent === n.id && !c.archived) &&
    view.board.areas.every((a) =>
      a.checks.every(
        (t) =>
          (a.manager !== n.id && t.assignee !== n.id) ||
          (t.state === 'done' && !!t.completed && t.completed <= now)
      )
    )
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
