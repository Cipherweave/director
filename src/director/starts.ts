import { checkStart } from './capacity'
import { untagged } from './quoted'
import { add, type Chat, type View } from './shared'

/** Open projects used when checking the files of older helpers. */
export const open = new Set<View>()

/** Keep words for a saved assignment that has yet to open. */
export function toTask(n: Chat, text: string, from: string) {
  const wish = n.task?.wish
  if (!wish || n.conversation || !(n.task?.waits || (n.held && n.deferred?.returning === false))) {
    return false
  }
  const more = `\n\n${from === 'You' ? text : untagged(text)}`
  wish.spec += more
  if (n.deferred) {
    const before = n.deferred.text
    n.deferred.text += more
    if (n.first?.text === before) {
      n.first.text = n.deferred.text
    }
    if (n.outgoing?.words === before) {
      n.outgoing.words = n.deferred.text
    }
  }
  add(n, text, from)
  return true
}

export const enter = (view: View, n: Chat, manual: boolean, force?: boolean) =>
  checkStart(force, manual, {
    id: n.id,
    agent: n.agent,
    project: view.folder,
    folder: n.folder || view.folder,
    side: view.wsl ? 'ubuntu' : undefined
  })
