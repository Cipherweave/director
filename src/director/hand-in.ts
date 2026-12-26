// A message for an agent that is working goes in after the step it is on, the way both programs
// take in what one types while they work: as the answer to their own "a step ended" hook.
// Until then it waits in the queue, where the person can still change it or take it back.
import { randomBytes } from 'node:crypto'
import { open } from 'node:fs/promises'
import { add, type Chat } from './shared'
import { transcriptPath, type Hook } from './program-events'
import { untagged } from './quoted'
import { terminalContent } from './upload'
import { received } from './receipts'
import { reopen } from './task'

type Waiting = NonNullable<Chat['queued']>[number]
/** So much of a saved chat is read at once, and so often at the most, from its end back. */
const PART = 8 * 1024 * 1024
const PARTS = 8
/** A line of a chat in a form we know, whoever wrote it. */
const KNOWN = /^\{[^\n]{0,200}"type":"(response_item|assistant)"/m
/** What a program takes in this way without cutting it short. */
const LIMIT = 8000
/** Timers and the app's own "go on" wait for the idle prompt; so does a command. */
const now = (q: Waiting) =>
  !q.held && !['Timer', 'Director app'].includes(q.from) && !q.text.trimStart().startsWith('/')

export function handIn(node: Chat, folder: string) {
  if (node.reloading) {
    return
  }
  const taken: (Waiting & { mark: string })[] = []
  let room = LIMIT
  for (const q of node.queued ?? []) {
    const { text } = terminalContent(q.text, q.files ?? [], folder, false)
    // In order, always: what does not fit now keeps everything after it waiting too.
    if (!now(q) || text.length > room) {
      break
    }
    room -= text.length
    taken.push({ ...q, mark: randomBytes(4).toString('hex') })
  }
  if (!taken.length) {
    return
  }
  node.queued = node.queued!.slice(taken.length)
  if (!node.queued.length) {
    node.queued = undefined
  }
  for (const { text, from, files } of taken) {
    if (node.kept) {
      reopen(node, from)
    }
    add(node, text, from)
    if (files?.length) {
      node.messages.at(-1)!.files = files
    }
  }
  return {
    taken,
    text: taken
      .map((q) => {
        const own = q.from === 'You'
        // Only the person's words stay as they are: an agent's could end the block and go on as them.
        const words = own ? q.text : untagged(q.text)
        const { text } = terminalContent(words, q.files ?? [], folder, false)
        const who = own ? 'The user' : 'The Director you report to'
        return `${who} sent this message while you were working. Treat it like any other message from them and take it into account now:\n<message id="${q.mark}">\n${text}\n</message>`
      })
      .join('\n\n')
  }
}

/** At the end of a turn: which of the handed messages the program never wrote down. */
export async function notTaken(
  node: Chat,
  folder: string,
  f: Hook,
  handed: (Waiting & { mark: string })[]
) {
  const path = await transcriptPath(node, folder, f).catch(() => undefined)
  if (!path) {
    return []
  }
  const handle = await open(path, 'r')
  try {
    let missing = handed
    let cut = Buffer.alloc(0)
    let known = false
    // From the end back to the last thing said to it: pages of tool output say nothing.
    let to = (await handle.stat()).size
    for (let i = 0; i < PARTS && to > 0 && missing.length; i++) {
      const from = Math.max(0, to - PART)
      const { buffer } = await handle.read(Buffer.alloc(to - from), 0, to - from, from)
      const part = Buffer.concat([buffer, cut])
      const start = from ? part.indexOf('\n') + 1 || part.length : 0
      const lines = part.subarray(start)
      cut = part.subarray(0, start)
      missing = missing.filter((q) => !lines.includes(q.mark))
      const text = lines.toString('utf8')
      if (text.split('\n').some(received)) {
        return missing
      }
      known ||= KNOWN.test(text)
      to = from
    }
    // Not one line in a form we know says nothing about what arrived: nothing goes again.
    return known ? missing : []
  } finally {
    await handle.close()
  }
}

/** Not taken after all: no message of the chat yet, and first in the queue again. */
export function waitAgain(node: Chat, lost: Waiting[]) {
  for (const { text, from } of lost) {
    const i = node.messages.findLastIndex((m) => m.text === text && m.from === from)
    node.messages = node.messages.filter((_, j) => j !== i)
  }
  node.queued = [
    ...lost.map(({ text, from, files, at, by, words }) => ({ text, from, files, at, by, words })),
    ...(node.queued ?? [])
  ]
}

/** The messages one session was handed mid turn, until its transcript shows that it took them. */
export function handing(
  node: Chat,
  folder: string,
  record: (reason: string) => void,
  changed: () => void
) {
  let handed: NonNullable<ReturnType<typeof handIn>>['taken'] = []
  return {
    forget() {
      handed = []
    },
    step() {
      const given = handIn(node, folder)
      if (given) {
        handed.push(...given.taken)
        record(`${given.taken.length} message handed over mid turn`)
        changed()
      }
      return given?.text
    },
    /** One that the program never wrote down goes back in front of the queue. */
    async settle(f: Hook) {
      const list = handed
      handed = []
      const lost = list.length ? await notTaken(node, folder, f, list).catch(() => []) : []
      if (lost.length) {
        record(`${lost.length} handed message not taken`)
        waitAgain(node, lost)
        changed()
      }
    }
  }
}
