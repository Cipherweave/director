import { releaseSlot } from './capacity'
import { add, type Chat, type View } from './shared'
import { releaseChildren, retire } from './native'
import type { provider } from './provider'
import type { flags } from './commands'
export function closers(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  update: () => void,
  close: (n: Chat) => void,
  changing: (id: string) => boolean
) {
  async function finish(n: Chat, reason: string, automatic = false) {
    if (n.kept || !n.parent || n.archived || n.closing || n.retired || n.helper || changing(n.id)) {
      throw new Error(
        'Choose an active helper for worker-stop. Use manager-remove for an always on Manager.'
      )
    }
    if (view.board.nodes.some((c) => c.parent === n.id && !c.helper && !c.archived && !c.retired)) {
      throw new Error('Use worker-stop for the child helper first.')
    }
    n.closing = true
    const client = clients.get(n.id)
    if (client && !(await client.finish())) {
      n.closing = false
      n.line = 'Could not verify closure'
      update()
      throw new Error('Could not verify that the helper stopped.')
    }
    releaseSlot(n.slot)
    close(n)
    releaseChildren(view, n, update)
    n.tasks = 0
    n.closing = false
    n.state = automatic ? 'Done' : 'Stopped'
    n.line = 'Closed'
    const parent = view.board.nodes.find((p) => p.id === n.parent)
    const result = n.messages.findLast((m) => m.from === n.name && !m.tool)?.text
    if (parent) {
      add(parent, automatic ? result || 'Finished' : `Closed. ${reason}`, n.name)
    }
    retire(view, n, update)
    update()
    return { closed: n.id, reason, result }
  }
  function stop(actor: Chat, arg: ReturnType<typeof flags>) {
    const id = arg('id', false),
      name = arg('name', false)
    const rows = view.board.nodes.filter(
      (x) =>
        x.parent &&
        !x.kept &&
        !x.archived &&
        !x.retired &&
        (x.parent === actor.id || !actor.parent) &&
        (id ? x.id === id : x.name === name)
    )
    if (rows.length !== 1) {
      throw new Error(
        'Use worker-stop --id ID --reason "Finished" for one of your helpers. Use manager-remove --name for a Manager.'
      )
    }
    if (rows[0].observed) {
      throw new Error(
        'Use the program’s own stop tool for its native task. worker-stop controls Director helpers.'
      )
    }
    return finish(rows[0], arg('reason', false) || 'Stopped by owner')
  }
  return { stop, finish }
}
