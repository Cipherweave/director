import { add, type Chat, type View } from './shared'
import { releaseChildren, retire } from './native'
import { keepHandedIn } from './answer'
import type { provider } from './provider'
import { holdsWork, removeCopy } from './copies'
import { audit } from './signals'
import { open } from './starts'
/** Says where its work is when that is not in the project yet. Nothing is removed at closing. */
async function tellCopy(n: Chat, tell?: (n: Chat, text: string) => void) {
  const copy = n.task?.copy
  if (!copy || copy.joined || !tell) {
    return
  }
  // The row leaves the map first.
  await new Promise((done) => setTimeout(done, 1500))
  const why = await holdsWork(copy).catch(() => ['git gave no answer'])
  if (why.length && n.archived) {
    tell(
      n,
      `left its work in ${copy.folder}, branch ${copy.branch}: ${why.join('; ')}. Join that branch into your project.`
    )
  }
}

/** Removes the copy of a closed helper when nothing in it can be lost, and writes that down. */
export async function dropCopy(n: Chat) {
  const copy = n.task?.copy
  if (!copy || copy.joined) {
    return
  }
  let begun = false
  const begin = () => {
    begun = true
    audit(`clean-up: removing the finished copy ${copy.folder}`)
  }
  const tabs = () => [...open].map((view) => ({ ...view.board, folder: view.folder }))
  const { removed, why } = await removeCopy(tabs, n, { begin })
  if (removed) {
    copy.joined = Date.now()
    audit(`clean-up: removed. Its work is in ${copy.from}, its branch ${copy.branch} stays`)
  } else if (begun) {
    audit(`clean-up: NOT removed, look at what is left there: ${why.join('; ')}`)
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
    retire(view, n, update)
    void tellCopy(n, tell)
    update()
    return { closed: n.id, reason, result }
  }
  /** At once, not when its program is closed: the parent may go on with it now. */
  function handed(n: Chat, report: string) {
    keepHandedIn(n, report)
    update()
  }
  return { finish, handed }
}
