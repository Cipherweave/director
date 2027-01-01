import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { backwards, forwards } from './records'
import { transcriptPath, type Hook } from './program-events'
import { brought, OPENING, rowText, senderOf, writer } from './writer'
import { typedByUs, wordsOf } from './prompt-origin'
import { isTyped, wordsIn } from './unread'
import { askedNotes, reloadText } from './readback'
import {
  rememberChecklistMessage,
  startChecklistInbox,
  type ChecklistInbox
} from './checklist-messages'
import type { Board, Chat } from './shared'

const digest = (text: string) => createHash('sha256').update(wordsIn(text)).digest('base64url')

type Receipt = { session: string; hash: string; turn?: string }
const drafts = new WeakSet<NonNullable<Chat['outgoing']>>()

/** A prompt from the app is already known, even before the provider writes it to disk. */
export function checklistDraft(
  n: Chat,
  director: Chat | undefined,
  session: string | undefined,
  prompt: string,
  now = Date.now(),
  turn?: string
) {
  const draft = n.outgoing
  const inbox = n.checklistInbox
  if (
    !director ||
    n.parent !== director.id ||
    !inbox ||
    !draft ||
    !session ||
    !prompt ||
    drafts.has(draft) ||
    !isTyped(prompt, draft)
  )
    return
  drafts.add(draft)
  inbox.receipts = (inbox.receipts ?? []).filter((r) => r.session === session).slice(-49)
  inbox.receipts.push({ session, hash: digest(prompt), turn })
  if (draft.from === 'You' || draft.from === director.name) {
    rememberChecklistMessage(inbox, draft.from, now, draft.text)
  }
}

type Data = Record<string, any>

const sent = new WeakMap<Chat, string[]>()
const plain = (text: string) => text.replace(/[\\'"\s]+/g, '')

/** Codex keeps no sender of a queued message. The Director's own command says that it wrote it. */
export function noteQueued(director: Chat, command: unknown) {
  if (typeof command !== 'string' || !/\bcodex\s+queue\s/.test(command)) return
  // What stands before the first call belongs to it: the text can be set there.
  const [before, ...calls] = command.split(/\bcodex\s+queue\s/)
  calls[0] = before + calls[0]
  sent.set(director, [...(sent.get(director) ?? []), ...calls.map(plain)].slice(-50))
}

/** Each call counts for one message: the same words once more are somebody else's. */
function queuedBy(director: Chat, n: Chat, text: string) {
  const list = sent.get(director) ?? []
  // The helper cuts a long command: the beginning of the message is what both have.
  const words = plain(text.slice(0, 300))
  const found = list.findIndex(
    (call) =>
      !!n.conversation && call.includes(plain(n.conversation)) && !!words && call.includes(words)
  )
  if (found >= 0) list.splice(found, 1)
  return found >= 0
}

/** Provider records only, and for a queued Codex message what the Director was seen to send. */
function input(n: Chat, director: Chat, row: Data) {
  const at = Date.parse(row.timestamp)
  if (!Number.isFinite(at) || row.isSidechain) return
  if (n.agent === 'codex') {
    const p = row.payload
    if (row.type !== 'event_msg' || p?.type !== 'item_completed' || p.item?.type !== 'UserMessage')
      return
    const text = Array.isArray(p.item.content)
      ? p.item.content
          .flatMap((part: Data) =>
            part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
          )
          .join('\n')
      : ''
    if (!text) return
    const other = p.item.client_id
    const from = !other ? 'You' : queuedBy(director, n, text) ? director.name : undefined
    return { at, text, from, turn: p.turn_id }
  }
  if (row.type !== 'user' && row.attachment?.type !== 'queued_command') return
  const text = rowText(row)
  if (!text) return
  // At rest a message is a record of its own; at work Claude takes it in between, as an attachment.
  const origin = row.type === 'user' ? row.origin : row.attachment.origin
  if (origin?.kind === 'peer') {
    // The program's own record of the sender counts too, where it has one.
    const sender = senderOf(text)
    if (sender && sender === director.address && (origin.name ?? sender) === sender) {
      const words = text.replace(OPENING, '').split('</cross-session-message>', 1)[0]
      return { at, text: words, from: director.name }
    }
    return
  }
  if (brought(text) || writer(row) !== 'person') return
  return { at, text, from: 'You' }
}

export function readChecklistInput(
  n: Chat,
  director: Chat,
  inbox: ChecklistInbox,
  session: string,
  line: string
) {
  if (
    !line.includes(n.agent === 'codex' ? '"UserMessage"' : '"user"') &&
    !line.includes('"queued_command"')
  )
    return
  let row: Data
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  if (!row || (row.sessionId && row.sessionId !== session)) return
  const message = input(n, director, row)
  if (!message || message.at < inbox.since) return
  const receipt =
    inbox.receipts?.findIndex(
      (r: Receipt) =>
        r.session === session &&
        (!r.turn || r.turn === message.turn) &&
        r.hash === digest(message.text)
    ) ?? -1
  if (receipt >= 0) {
    inbox.receipts!.splice(receipt, 1)
    return
  }
  if (message.from && !reloadText(message.text) && !askedNotes(message.text)) {
    rememberChecklistMessage(inbox, message.from, message.at, message.text)
  }
}

const reads = new WeakMap<Chat, Promise<void>>()
export async function readChecklistMessages(
  board: Board,
  n: Chat,
  folder: string,
  f: Hook,
  now = Date.now()
) {
  const inbox = startChecklistInbox(n, now)
  const director = board.nodes[0]
  if (!inbox || n.parent !== director?.id || f.agent_id != null) return
  if (n.conversation && f.session_id !== n.conversation) return
  // The hook leaves out a very long text: the one on its way is ours then, never the person's.
  const prompt =
    f.prompt ?? (f.prompt_omitted && typedByUs(n, f) ? wordsOf(n.outgoing!) : undefined)
  if (f.hook_event_name === 'UserPromptSubmit' && prompt) {
    checklistDraft(n, director, f.session_id, prompt, now, f.turn_id)
  }
  const source = f.transcript_path
    ? f
    : n.transcript && {
        session_id: n.transcript.session,
        transcript_path: n.transcript.path
      }
  if (!source?.session_id) return
  const read = async () => {
    const path = await transcriptPath(n, folder, source)
    if (!path) return
    const handle = await open(path, 'r')
    try {
      const { size } = await handle.stat()
      const session = source.session_id
      const cursor = inbox.cursor
      const from =
        cursor?.session === session && cursor.bytes <= size
          ? cursor.bytes
          : await backwards(handle, size, (line) => {
              // Both providers put the timestamp on the outer record.
              try {
                const stamp = /^\s*\{\s*"timestamp"\s*:\s*"([^"]+)"/.exec(line)?.[1]
                return Date.parse(stamp ?? JSON.parse(line)?.timestamp) < inbox.since
              } catch {
                return false
              }
            })
      if (from >= size) return
      const bytes = await forwards(handle, from, size, (line) => {
        readChecklistInput(n, director, inbox, session, line)
      })
      inbox.cursor = { session, bytes }
    } finally {
      await handle.close()
    }
  }
  const current = (reads.get(n) ?? Promise.resolve()).then(read).catch(() => undefined)
  reads.set(n, current)
  await current
}
