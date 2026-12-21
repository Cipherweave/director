import { add, type Chat, type View } from './shared'
import { releaseChildren, retire } from './native'
import { keepHandedIn, toRead } from './answer'
import type { provider } from './provider'
import { letGo } from './claims'
import { removeCopy } from './copies'
import { boards } from './starts'
/** Its copy goes once everything in it is in the project; until then it stays, and why is said. */
export async function dropCopy(
  view: View,
  n: Chat,
  tell?: (n: Chat, text: string) => void,
  after = 1500
) {
  const copy = n.task?.copy
  if (!copy || copy.joined) {
    return
  }
  // The row leaves the map first.
  await new Promise((done) => setTimeout(done, after))
  const { removed, why } = await removeCopy(boards(), n).catch((e: unknown) => ({
    removed: false,
    why: [e instanceof Error ? e.message : 'git gave no answer']
  }))
  if (removed) {
    copy.joined = Date.now()
  } else if (n.archived) {
    tell?.(
      n,
      `left its work in ${copy.folder}, branch ${copy.branch}: ${why.join('; ')}. Join that branch into your project; the copy is removed by itself then.`
    )
  }
}
export function closers(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  update: () => void,
  close: (n: Chat) => void,
  changing: (id: string) => boolean,
  tell?: (n: Chat, text: string) => void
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
    letGo(n)
    retire(view, n, update)
    void dropCopy(view, n, tell)
    update()
    return { closed: n.id, reason, result }
  }
  /** At once, not when its program is closed: the parent may go on with it now. */
  function handed(n: Chat, report: string) {
    keepHandedIn(n, report)
    toRead(n)
    update()
  }
  return { finish, handed }
}
