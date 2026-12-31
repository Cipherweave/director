// Who wrote a message. Chat shows what the person typed and what the agent did, nothing else:
// no word of another agent, of the program itself or of this app.
import { isKnownHarnessInjectedUserTurnText } from '../shared/agent-session/journal/harness-injected-user-turns'
import type { Chat } from './shared'

type Data = Record<string, unknown>
const object = (v: unknown): Data => (v && typeof v === 'object' ? (v as Data) : {})
const parts = (v: unknown) => (Array.isArray(v) ? v.map(object) : [])

/** The words of a user row, also of one that waited while the agent worked. */
export function rowText(row: Data) {
  const content =
    row.type === 'attachment' ? object(row.attachment).prompt : object(row.message).content
  return typeof content === 'string'
    ? content
    : parts(content)
        .flatMap((p) => (p.type === 'text' && typeof p.text === 'string' ? [p.text] : []))
        .join('\n')
}

/** By its words alone: only for a row or an old saved message that does not say who wrote it. */
export function programText(text: string) {
  return (
    /^\s*(?:(?:Stop |SubagentStop )?hook feedback:\s|<hook[-_][\w-]+[\s>]|\[Image: (?:source|original)\b|Tool loaded\.?\s*$)/i.test(
      text
    ) || isKnownHarnessInjectedUserTurnText(text)
  )
}

/**
 * Who wrote this user row of a transcript. The program marks it: where it came from, how it was
 * put in, and whether it is its own side note. Only a row without any mark is judged by its words.
 */
export function writer(row: Data): 'person' | 'other' {
  const source = row.type === 'attachment' ? object(row.attachment) : row
  const origin = object(source.origin).kind
  if (
    source.isMeta ||
    row.isMeta ||
    row.isCompactSummary ||
    parts(object(row.message).content).some((p) => p.type === 'tool_result')
  ) {
    return 'other'
  }
  if (typeof origin === 'string') {
    return origin === 'human' ? 'person' : 'other'
  }
  if (row.promptSource === 'typed') {
    return 'person'
  }
  return row.promptSource === 'system' || programText(rowText(row)) ? 'other' : 'person'
}

/** Another Claude session sent it: Claude Code's own words round a message (hook_text.go has the same rule). */
export const brought = (prompt = '') =>
  /^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message\s/.test(prompt)

/** Only the mark that opens the text names the sender: one further in is part of the message. */
export const OPENING =
  /^\s*(?:Another Claude session sent a message:\s*)?<cross-session-message\s([^<>]*)>/
export const senderOf = (text: string) =>
  OPENING.exec(text)?.[1].match(/(?:^|\s)from-name="([^"]*)"/)?.[1]

type Message = Chat['messages'][number]
/** What Chat shows: the person's words, the agent's words and steps, and what the app tells them. */
export function shown(m: Message, name: string) {
  return m.from === 'You'
    ? !!m.typed || !programText(m.text)
    : m.from === name || !!m.tool || !!m.speed || !!m.note
}
