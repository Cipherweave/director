// One tab's side of a lost Ubuntu connection: which ends count as one, and how the tab gets its
// Ubuntu back. The waiting and the trying again are the same for all tabs (ubuntu-link.ts).
import { discover, UNREACHABLE, windows } from './runtime'
import { AWAY, link, type Tab } from './ubuntu-link'
import { afterEnd } from './notices'
import { wake } from './resume'
import { tell as note, type Chat, type View } from './shared'
import type { Event } from './provider'

type Act = Pick<Tab, 'connect' | 'launch' | 'say' | 'update' | 'tell'>

export function reconnector(view: View, act: Act, ubuntu = windows, shared = link) {
  const tab: Tab = {
    ...act,
    view,
    async connect() {
      if (!view.available.length) {
        try {
          await discover(view, true)
        } catch (err) {
          if (err instanceof Error && err.message === UNREACHABLE) {
            throw err
          }
          // Ubuntu answered; what is wrong now is the folder, and trying again cannot help.
          return
        }
        view.error = undefined
      }
      await act.connect()
    },
    ended(n, reason) {
      n.line = reason
      note(n, reason)
      afterEnd(n, !!n.cut, reason, act.tell, () => wake([n], act, act.update))
    }
  }
  return {
    /** An agent ended. True when that may be the connection: it is looked after from here on. */
    took(n: Chat, e: Event, busy: boolean) {
      const inside = ubuntu && (n.folder || view.folder).startsWith('/')
      if (!inside || !n.interactive || !e.gone || !e.failure) {
        return false
      }
      if (n.outgoing && !n.deferred) {
        // It never went in: it waits again, before every later message.
        n.queued = [{ ...n.outgoing, at: Date.now() }, ...(n.queued ?? [])].map(
          ({ text, from, at, files }) => ({ text, from, at, files })
        )
        n.outgoing = undefined
      }
      n.cut ||= busy
      Object.assign(n, { state: 'Paused', line: e.failure })
      shared.lost(tab, n, e.gone, e.failure)
      return true
    },
    /** True when this tab's Ubuntu does not answer as the app starts: `then` runs once it does. */
    start(then: () => void) {
      const away = !!(ubuntu && view.wsl && view.error && view.board.nodes.length)
      if (away) {
        for (const n of view.board.nodes) {
          n.line = n.coming ? AWAY : n.line
        }
        shared.unreachable(tab, then)
      }
      return away
    },
    drop: () => shared.drop(view)
  }
}
