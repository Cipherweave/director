import type { Chat } from './shared'

/** Working now: mid turn (also while it waits for a tool or a lock), reloading or closing. */
export const isWorking = (n: Pick<Chat, 'state' | 'reloading' | 'closing'>) =>
  n.state === 'Working' || !!n.reloading || !!n.closing

/** Called whenever the view is about to be shown: starts and stops each row's timer. */
export function track(nodes: Chat[], now: number) {
  for (const n of nodes) {
    const working = isWorking(n) && !n.archived
    if (working && n.workingSince == null) {
      n.workingSince = now
      n.idleSince = undefined
    } else if (!working && n.workingSince != null) {
      n.worked = (n.worked ?? 0) + Math.max(0, now - n.workingSince)
      n.workingSince = undefined
      n.idleSince = now
    }
  }
}
