import { posix } from 'node:path'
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

/** The words the app itself has for a reason. Only these are written down, never a path or a name. */
const KIND =
  /^\d+ (?:commits? (?:not joined|on no branch)|not in a commit|ignored by git|seen by git only through a filter|stashed|files git was told to overlook)|^another repository inside it$|^git does not list it as a copy$|^it is (?:on another branch|not a copy the app made|mounted at)|^a merge or the like is begun|(?:leads into it|uses it|names it|has it as its folder|is mounted in it|does not show where it works|could not be (?:read|checked|compared)(?: in (?:full|time))?)$/
const kinds = (why: string[]) => why.map((w) => KIND.exec(w)?.[0] ?? 'another reason').join('; ')

/** Why each copy stayed when it was last asked: written down again only when that changes. */
const kept = new WeakMap<object, string>()

/** Removes the copy of a closed helper when nothing in it can be lost, and writes that down. */
export async function dropCopy(n: Chat) {
  const copy = n.task?.copy
  if (!copy || copy.joined) {
    return
  }
  const name = posix.basename(copy.folder)
  let begun = false
  const begin = () => {
    begun = true
    audit(`clean-up: removing the finished copy ${name}`)
  }
  const tabs = () => [...open].map((view) => ({ ...view.board, folder: view.folder }))
  const { removed, why } = await removeCopy(tabs, n, { begin })
  if (removed) {
    copy.joined = Date.now()
    audit(`clean-up: removed ${name}. Its work is in the project, its branch stays`)
  } else if (begun) {
    audit(`clean-up: ${name} NOT removed, look at what is left there: ${kinds(why)}`)
  } else if (kept.get(copy) !== kinds(why)) {
    kept.set(copy, kinds(why))
    audit(`clean-up: kept ${name}: ${kinds(why)}`)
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
