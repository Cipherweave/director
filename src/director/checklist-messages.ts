import { quoted } from './quoted'
import type { Chat } from './shared'

export type ChecklistMessage = {
  id: number
  from: string
  at: number
  words: string
  held?: boolean
}
export type ChecklistInbox = {
  since: number
  next: number
  pending: ChecklistMessage[]
  cursor?: { session: string; bytes: number }
  /** The newest ones answered: one message can hold two tasks, and the second row names it too. */
  answered?: ChecklistMessage[]
  receipts?: { session: string; hash: string; turn?: string }[]
}
export const checklistManager = (n: Chat) => !!n.parent && !!n.kept && !n.observed

export function startChecklistInbox(n: Chat, now = Date.now()) {
  if (checklistManager(n)) return (n.checklistInbox ??= { since: now, next: 1, pending: [] })
}

export function rememberChecklistMessage(
  inbox: ChecklistInbox,
  from: string,
  at: number,
  text: string
) {
  if (at < inbox.since) return
  inbox.pending.push({ id: inbox.next++, from, at, words: quoted(text.slice(0, 1000), 120) })
}

const instructions =
  'Answer each message with checklist --add "task" --message ID, --task-of "row" --message ID, or --no-task --message ID. A message with two tasks gets two rows, each with its ID.'

export function messageNote(
  messages: ChecklistMessage[],
  cap: number,
  size: (s: string) => number
) {
  if (!messages.length) return
  let text = instructions
  const shown = []
  for (const m of messages) {
    const line = `\n${m.id} | ${quoted(m.from, 60)} | ${new Date(m.at).toISOString()} | ${m.words}`
    if (size(text + line) > cap - 80) break
    text += line
    shown.push(m)
  }
  if (shown.length < messages.length) {
    text += `\n${messages.length - shown.length} more. Answer the messages listed here first.`
  }
  return { text, shown }
}

/** Never a guess: while a manager answers, another message can come in that it has not read. */
export function selectMessages(n: Chat, ids: string[]) {
  const { pending = [], answered = [] } = n.checklistInbox ?? {}
  const selected = [...pending, ...answered].filter((m) => ids.includes(String(m.id)))
  if (selected.length !== new Set(ids).size) {
    throw new Error('No message has that ID. The hook note lists the messages with their IDs.')
  }
  return selected
}

export function answerMessages(n: Chat, messages: ChecklistMessage[]) {
  const inbox = n.checklistInbox
  if (!inbox || !messages.length) return
  inbox.pending = inbox.pending.filter((m) => !messages.includes(m))
  inbox.answered = [
    ...(inbox.answered ?? []).filter((m) => !messages.includes(m)),
    ...messages
  ].slice(-20)
}
