// What a saved chat says of words that went into Claude. It is read from where it ended as they went
// in: what stands behind that place came after them, whatever any clock says.
import { open, stat } from 'node:fs/promises'
import { forwards } from './records'
import { squeeze } from './readback'
import { rowText } from './writer'

/** A saved chat, and how long it was at one moment. */
export type Place = { session: string; path: string; bytes: number }
export type Row = {
  /**
   * Put into Claude's own queue, the next one of it taken, one taken by its words, taken back by the
   * person; read as a turn begins, or in the middle of one; an answer; a command that ran.
   */
  as: 'queued' | 'next' | 'out' | 'back' | 'read' | 'late' | 'said' | 'ran'
  text: string
  start: number
  /** A message of another agent: Claude puts words of its own around it. */
  peer?: boolean
}
const QUEUE = { enqueue: 'queued', dequeue: 'next', remove: 'out', popAll: 'back' } as const

/** Not documented: recorded from Claude Code 2.1.357. */
export function rowOf(line: string, start = 0): Row | undefined {
  let row
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  if (!row || row.isSidechain) {
    return
  }
  const { type } = row
  if (type === 'queue-operation') {
    const as = QUEUE[row.operation as keyof typeof QUEUE]
    return as && { as, text: String(row.content ?? ''), start }
  }
  const text = type === 'system' ? String(row.content ?? '') : rowText(row)
  if (['user', 'system'].includes(type) && /^\s*(?:<command-name>|Unknown command: )/.test(text)) {
    return { as: 'ran', text, start }
  }
  if (type === 'user') {
    return { as: 'read', text, start, peer: row.origin?.kind === 'peer' }
  }
  if (type === 'assistant') {
    return { as: 'said', text, start }
  }
  if (type === 'attachment' && row.attachment?.type === 'queued_command') {
    return { as: 'late', text, start }
  }
}

/** A chat that was never written holds nothing. Every other trouble is the caller's. */
export const notThere = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') {
    throw error
  }
}
export const lengthOf = async (path: string) => (await stat(path).catch(notThere))?.size ?? 0
export async function rowsFrom(path: string, from: number, wanted?: (line: string) => boolean) {
  const rows: Row[] = []
  const handle = await open(path, 'r').catch(notThere)
  try {
    const size = (await handle?.stat())?.size ?? 0
    if (handle && from < size) {
      await forwards(handle, from, size, (line, start) => {
        const row = !wanted || wanted(line) ? rowOf(line, start) : undefined
        if (row) {
          rows.push(row)
        }
      })
    }
  } finally {
    await handle?.close()
  }
  return rows
}

/** As one compares them: without the marks of pictures before them. */
export const wordsIn = (text: string) => squeeze(text.replace(/^(?:\s*\[Image #\d+\])+/, ''))
type Typed = { text: string; words?: string; files?: unknown[] }
/** A prompt is this message as it was typed and nothing else: behind its words the paths of its files. */
export function isTyped(prompt: string, { text, words = text, files }: Typed) {
  const [said, own] = [wordsIn(prompt), wordsIn(words)]
  return said === own || (!!files?.length && said.startsWith(`${own}Attachedfile`))
}

/** Those of these messages that still stand in Claude's own queue after these rows. */
export function unreadIn<T extends { prompt: string }>(rows: Row[], taken: T[]) {
  const open: string[] = []
  const settle = (is: (waiting: string) => boolean) => {
    const i = open.findIndex(is)
    return i !== -1 && !!open.splice(i, 1)
  }
  for (const { as, text, peer } of rows) {
    const said = squeeze(text)
    if (as === 'queued') {
      open.push(said)
    } else if (as === 'ran') {
      settle((o) => o.startsWith('/'))
    } else if (['out', 'back', 'read'].includes(as)) {
      settle(
        (o) => o === said || (!!peer && o.startsWith('<cross-session-message') && said.includes(o))
      )
    }
  }
  // The newest of the same words are the ones still waiting.
  return taken.reduceRight<T[]>(
    (left, t) => (settle((o) => o === squeeze(t.prompt)) ? [t, ...left] : left),
    []
  )
}

/**
 * The same at the end of a turn, whose last words are `answer`. Claude writes its chat a moment late,
 * in order: what stands open counts once these words are there.
 */
export async function stillUnread<T extends { prompt: string }>(
  read: () => Promise<Row[]>,
  taken: T[],
  answer: string
) {
  for (let tries = 0; taken.length; tries++) {
    const rows = await read()
    const left = unreadIn(rows, taken)
    const whole = !!answer && rows.some((r) => r.as === 'said' && r.text.includes(answer))
    if (!left.length || whole || tries === 10) {
      return left
    }
    await new Promise((done) => setTimeout(done, 100))
  }
  return []
}

export type CommandRow = 'ran' | 'waits' | undefined
// Of the command typed at this place: it ran, or Claude keeps one, this or another, in its own queue
// for later. /compact opens no menu: kept there, it is as good as run.
export function commandIn(rows: Row[], from: number): CommandRow {
  let queue: string[] = []
  // Taken, their own rows still to come: Claude takes the next one before it writes the last one's.
  const going: string[] = []
  let over = false
  const menu = (q: string) => /^\/(?!compact\b)/.test(q)
  for (const { as, text, start } of rows) {
    if (as === 'queued') {
      queue.push(text)
      over ||= start >= from && /^\/compact\b/.test(text)
    } else if (as === 'next') {
      going.push(...queue.splice(0, 1).filter(menu))
    } else if (as === 'out') {
      queue = queue.filter((q) => q !== text)
    } else if (as === 'ran') {
      const i = going.findIndex((q) => q.split(/\s/)[0] === /\/[^\s<]+/.exec(text)?.[0])
      going.splice(i, i === -1 ? 0 : 1)
      over ||= start >= from
    } else if (as === 'back') {
      // Taken back into the box by the person, it is as good as over.
      over ||= queue.some(menu)
      queue = []
    }
  }
  return queue.some(menu) ? 'waits' : over && !going.length ? 'ran' : undefined
}
