// A terminal chat is woken by its own program. Claude keeps one hook command of ours waiting in
// the background (asyncRewake): it asks here once a second, and what it is given wakes the chat.
// Nothing is typed. The newest waiter of a chat replaces the one before it, so there is one.
import { check } from './receipts'
import { isParent, pendingFor, rests } from './wake-idle'
import { transcriptPath, type Hook } from './program-events'
import type { Board, Chat } from './shared'

export type Waited = { wake: string } | { stop: true } | undefined

export function waiter(board: Board, n: Chat, update: () => void, folder = n.folder ?? '') {
  let newest = 0,
    opened = 0,
    sending = false
  return async (f: Hook): Promise<Waited> => {
    const born = f.born ?? 0
    if (f.agent_id || born < newest) {
      return { stop: true }
    }
    newest = born
    // Its chat's name may arrive a moment after the first call, at a start and after /clear.
    if (f.session_id !== n.conversation) {
      return
    }
    const now = Date.now()
    if (sending || !f.delivered || !rests(n, now) || !isParent(board, n)) {
      return
    }
    // Look once more before anything goes again: a line that arrived never arrives twice.
    if (n.owed?.length && n.transcript) {
      const path = await transcriptPath(n, folder, {
        session_id: n.transcript.session,
        transcript_path: n.transcript.path
      } as Hook).catch(() => undefined)
      if (path) {
        await check(board, n, path, now)
        // A program opened anew has nothing on its way any more: what is missing was lost.
        if (f.from === 'SessionStart' && opened !== born) {
          opened = born
          for (const o of n.owed ?? []) {
            o.due ||= o.sent < born && o.tries < 5
          }
        }
      }
    }
    const pending = pendingFor(board, n, now)
    if (!pending) {
      return
    }
    sending = true
    f.delivered((sent) => {
      sending = false
      if (sent) {
        pending.sent()
        update()
      }
    })
    return { wake: pending.text }
  }
}
