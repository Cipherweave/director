import { add, type Chat, type View } from './shared'
import { releaseChildren, retire } from './native'
import { keepHandedIn } from './answer'
import type { provider } from './provider'
export function closers(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  update: () => void,
  close: (n: Chat) => void,
  changing: (id: string) => boolean
) {
  async function finish(n: Chat, reason: string, automatic = false, force = false) {
    if (
      n.kept ||
      !n.parent ||
      n.archived ||
      n.retired ||
      n.helper ||
      (!force && (n.closing || changing(n.id)))
    ) {
      throw new Error(
        'Choose an active helper for worker-stop. Use manager-remove for an always on Manager.'
      )
    }
    if (view.board.nodes.some((c) => c.parent === n.id && !c.helper && !c.archived && !c.retired)) {
      throw new Error('Use worker-stop for the child helper first.')
    }
    n.closing = true
    const client = clients.get(n.id)
    if (client && !(await client.finish()) && !force) {
      n.closing = false
      n.line = 'Could not verify closure'
      update()
      throw new Error('Could not verify that the helper stopped.')
    }
    close(n)
    releaseChildren(view, n, update)
    n.tasks = 0
    n.closing = false
    n.state = automatic ? 'Done' : 'Stopped'
    n.line = 'Closed'
    const parent = view.board.nodes.find((p) => p.id === n.parent)
    const result = n.task?.result ?? n.messages.findLast((m) => m.from === n.name && !m.tool)?.text
    if (!automatic && parent) {
      add(parent, `Closed. ${reason}`, n.name)
    }
    retire(view, n, update)
    update()
    return { closed: n.id, reason, result }
  }
  /** Kept with its row, for the map and the team command. */
  function handed(n: Chat, report: string) {
    keepHandedIn(n, report)
    update()
  }
  return { finish, handed }
}
