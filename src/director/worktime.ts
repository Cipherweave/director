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

/** What changes on the row when its agent goes on in a new chat: the time so far is the earlier chats'. */
export function newChat(n: Pick<Chat, 'worked' | 'workingSince'>, now = Date.now()) {
  const running = n.workingSince != null
  const worked = (n.worked ?? 0) + (running ? Math.max(0, now - n.workingSince!) : 0)
  return { worked, workedBefore: worked, workingSince: running ? now : undefined }
}

/**
 * An agent reloaded by a version that did not note this: how long it worked in its present chat is
 * not known, only that it cannot be longer than the time since that reload.
 */
export function sinceReload(n: Chat, now = Date.now()) {
  if (n.swapped && n.workedBefore === undefined) {
    n.workedBefore = Math.max(0, (n.worked ?? 0) - Math.max(0, now - n.swapped))
  }
}
