// Reads a terminal session's own transcript as a conversation: what the person asked and what
// the agent answered, without tool records, hidden reasoning or side conversations.
import { open, access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { transcriptPath } from './program-events'
import { writer } from './writer'
import { PERSON, type Turn } from './handover-data'
import type { Chat } from './shared'

type Row = {
  type?: string
  isSidechain?: boolean
  isMeta?: boolean
  isCompactSummary?: boolean
  sessionId?: string
  timestamp?: string
  message?: { content?: unknown }
}
/** One transcript line as a turn; `summary` marks the program's own digest of compacted history. */
export function turnOf(line: string, session: string, name: string) {
  let row: Row
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  if (
    !row ||
    row.isSidechain ||
    row.isMeta ||
    (row.sessionId && row.sessionId !== session) ||
    (row.type !== 'user' && row.type !== 'assistant')
  ) {
    return
  }
  const content = row.message?.content
  const text = Array.isArray(content)
    ? content
        .flatMap((p) => (p?.type === 'text' && typeof p.text === 'string' ? [p.text] : []))
        .join('\n')
    : content
  if (typeof text !== 'string' || !text.trim()) {
    return
  }
  const person = row.type === 'user'
  // What the program itself puts in as a user row (a finished task, a reminder) is not an ask.
  if (person && !row.isCompactSummary && writer(row) === 'other') {
    return
  }
  return {
    from: person ? PERSON : name,
    text: text.trim(),
    at: Date.parse(row.timestamp ?? '') || undefined,
    summary: person && !!row.isCompactSummary
  }
}

/** Turns in a piece of transcript text; a cut off first line is dropped. */
export function turnsIn(text: string, session: string, name: string, whole: boolean) {
  const lines = text.split('\n')
  return (whole ? lines : lines.slice(1)).flatMap((line) => turnOf(line, session, name) ?? [])
}

const TAIL = 6 * 1024 * 1024
const HEAD = 512 * 1024
/** The end of the conversation, its first ask and the last compaction digest. */
export async function conversation(n: Chat, folder: string) {
  const source = n.transcript
  if (!source || source.session !== n.conversation || n.agent !== 'claude') {
    return
  }
  const path = await transcriptPath(n, folder, {
    session_id: source.session,
    transcript_path: source.path
  })
  if (!path) {
    return
  }
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    const read = async (from: number, length: number) =>
      (await handle.read(Buffer.alloc(length), 0, length, from)).buffer.toString('utf8')
    const start = Math.max(0, size - TAIL)
    const tail = turnsIn(await read(start, size - start), source.session, n.name, start === 0)
    const head = start
      ? turnsIn(await read(0, Math.min(size, HEAD)), source.session, n.name, true)
      : tail
    const earlier = tail.findLast((t) => t.summary)?.text
    const turns: Turn[] = tail
      .filter((t) => !t.summary)
      .map(({ from, text, at }) => ({ from, text, at }))
    const first = head.find((t) => t.from === PERSON && !t.summary)
    // The program keeps a memory folder beside a project's transcripts.
    const memory = join(dirname(source.path), 'memory')
    return {
      turns,
      first,
      earlier,
      transcript: source.path,
      memory: (await access(join(dirname(path), 'memory')).then(
        () => true,
        () => false
      ))
        ? memory
        : undefined
    }
  } finally {
    await handle.close()
  }
}
