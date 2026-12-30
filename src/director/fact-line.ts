// The app's own line of fact to a chat: what happened to it, never how to work. It stands in the chat
// under the app's name, waits for the prompt like any message, and is written once.
import { tell, type Board, type Chat } from './shared'

export const APP = 'Director app'
/** Codex has no switch to go on with a turn that was cut off; Claude has one (runtime.ts). */
export const UPDATED =
  'From Director, the app, not from a person: Director was updated, and this chat was cut off in the middle of its work. You can go on where you stopped.'

type Line = NonNullable<Chat['queued']>[number]
const isFact = (q: Line) => !!q.fact

/** Before every message that waits. */
export function fact(n: Chat, text: string) {
  const line: Line = { text, from: APP, at: Date.now(), fact: true }
  n.queued = [line, ...(n.queued ?? []).filter((q) => !(q.fact && q.text === text))]
}

/** It went in: Chat keeps it as a quiet note, where the app's words to an agent are else not shown. */
export function told(n: Chat, line: Chat['outgoing']) {
  if (line?.fact) {
    n.messages.at(-1)!.note = true
  }
}

/** The chat ended (`over`) or was stopped first: the line goes, and the person reads that it did not
 *  arrive. One that was being typed as the program ended may have. */
export function dropFacts(n: Chat, over: boolean) {
  if (over && n.outgoing?.fact) {
    tell(n, `May not have arrived: ${n.outgoing.text}`)
  }
  const lost = (n.queued ?? []).filter(isFact)
  if (!lost.length) {
    return
  }
  const rest = n.queued?.filter((q) => !isFact(q))
  n.queued = rest?.length ? rest : undefined
  lost.forEach((q) => tell(n, `Not sent: ${q.text}`))
}

/** What a chat was in when its program went away: at a question it waits for the person. */
export const cutOff = (n: Chat, busy: boolean): Chat['cut'] =>
  n.question || n.state === 'Waiting for you' ? 'question' : busy || undefined

/** The saved map still has the background rows from before the programs were closed. */
export function commandsAtClose(board: Board) {
  const commands = new Map<string, Set<string>>()
  for (const n of board.nodes) {
    if (
      n.parent &&
      n.observed &&
      !n.archived &&
      !n.removed &&
      !n.retired &&
      n.state === 'Working' &&
      (n.helper === 'Process' || n.helper === 'Worker')
    ) {
      const names = commands.get(n.parent) ?? new Set<string>()
      names.add(n.name)
      commands.set(n.parent, names)
    }
  }
  return commands
}

export function commandsEnded(n: Chat, names: Set<string>) {
  const list = [...names].map((name) => JSON.stringify(name)).join(', ')
  fact(n, `From Director, the app: These background commands ended when Director closed: ${list}.`)
}
