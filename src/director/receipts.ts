// What a parent was handed about its team is kept until its own saved chat shows it. The app's
// word that it was sent is not enough: a hook's answer or a typed line can be lost on the way.
// What does not show up after the parent's turn is over is handed over again, and what has not
// arrived after two minutes is said on the map.
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { readBoardFacts } from './board-index'
import { untagged } from './quoted'
import { markRead, rows, type Marks } from './team-note'
import { isParent } from './wake-idle'
import type { Board, Chat } from './shared'

/** One hand-over that the parent's chat has not shown yet. */
export type Owed = {
  lines: string[]
  /** What is read once the chat shows all of them. */
  marks?: Marks
  /** When it was first and last handed over. */
  at: number
  sent: number
  tries: number
  /** The chat was looked at and does not show it: it goes again. */
  due?: boolean
}

export const SHOWN_AFTER = 120000
const PAUSES = [30000, 120000, 600000]
const TRIES = 5
/** Handed over again in one go: a command line has a limit (Windows: about 32,000 characters). */
const AT_ONCE = 6000
/** The programs' clocks may be a little apart from the app's. */
const SLACK = 60000
/** Far enough back for anything handed over lately; an older hand-over has been looked at before. */
const TAIL = 8 * 1024 * 1024

/** The lines of a note that carry news: its headings and footers are not messages. */
export const newsLines = (text: string) => text.split('\n').filter((l) => l.startsWith('- '))

export function owe(n: Chat, lines: string[], now = Date.now(), marks?: Marks) {
  if (lines.length) {
    n.owed = [...(n.owed ?? []), { lines, marks, at: now, sent: now, tries: 1 }]
  }
}

/** What goes again with the next hand-over, and what to call once it was handed over. */
export function again(n: Chat) {
  const due: Owed[] = []
  let size = 0
  // Oldest first, whole notes; one longer than the limit goes alone, the rest at the next wake.
  for (const o of (n.owed ?? []).filter((x) => x.due)) {
    const length = o.lines.join('\n').length + 1
    if (due.length && size + length > AT_ONCE) {
      break
    }
    due.push(o)
    size += length
  }
  if (!due.length) {
    return
  }
  return {
    // Kept by an older version they may still be as the agent wrote them.
    lines: due.flatMap((o) => o.lines.map(untagged)),
    sent(now = Date.now()) {
      for (const o of due) {
        Object.assign(o, { due: undefined, sent: now, tries: o.tries + 1 })
      }
    }
  }
}

type Said = { type?: string; text?: unknown; content?: unknown }
const words = (v: unknown): string[] =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.flatMap(words)
      : v && typeof v === 'object'
        ? words((v as Said).text ?? (v as Said).content)
        : []

/** The words one line of a saved chat shows the model; empty for everything else. */
export function received(line: string): { at: number; text: string } | undefined {
  let row
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  const a = row?.attachment
  const p = row?.payload
  const into =
    // Claude: a message, one typed while it worked, or what a hook added.
    row?.type === 'user'
      ? row.message?.content
      : a?.type === 'hook_additional_context'
        ? a.content
        : a?.type === 'queued_command'
          ? a.prompt
          : // Codex: a message of the person, or what a hook added.
            row?.type === 'response_item' && ['user', 'developer'].includes(p?.role)
            ? p.content
            : undefined
  if (into === undefined || row.isSidechain) {
    return
  }
  return { at: Date.parse(row.timestamp) || 0, text: words(into).join('\n') }
}

/** Which of these hand-overs the saved chat shows. Undefined when not one line of it can be read. */
export async function shownIn(path: string, owed: Owed[]) {
  const left = owed.map((o) => new Set(o.lines))
  let readable = false
  try {
    const { size } = await stat(path)
    const lines = createInterface({
      input: createReadStream(path, { start: Math.max(0, size - TAIL) }),
      crlfDelay: Infinity
    })
    for await (const line of lines) {
      const row = received(line)
      if (!row) {
        continue
      }
      readable = true
      owed.forEach((o, i) => {
        if (row.at >= o.at - SLACK) {
          left[i].forEach((l) => {
            // One kept by an older version went in without what could pass for a block.
            if (row.text.includes(l) || row.text.includes(untagged(l))) {
              left[i].delete(l)
            }
          })
        }
      })
    }
  } catch {
    return
  }
  return readable ? { gone: owed.filter((_, i) => !left[i].size), left } : undefined
}

/** Looks at one parent's chat: what it shows is forgotten, what is overdue is marked to go again. */
export async function check(board: Board, n: Chat, path: string, now = Date.now()) {
  const owed = n.owed ?? []
  if (!owed.length) {
    return false
  }
  const seen = await shownIn(path, owed)
  if (!seen) {
    return false
  }
  let changed = !!seen.gone.length
  owed.forEach((o, i) => {
    // Only what is missing goes again: a line that arrived never arrives twice.
    if (seen.left[i].size < o.lines.length) {
      o.lines = o.lines.filter((l) => seen.left[i].has(l))
      changed = true
    }
    const pause = PAUSES[Math.min(o.tries, PAUSES.length) - 1]
    const resting = n.state === 'Idle' && !n.question && (n.end ?? 0) > o.sent - SLACK
    if (o.lines.length && !o.due && o.tries < TRIES && resting && now - o.sent >= pause) {
      o.due = true
      changed = true
    }
  })
  // One handed over during the reading above stays as it is.
  for (const o of owed) {
    if (!o.lines.length && o.marks) {
      markRead(board, n, o.marks)
    }
  }
  const rest = (n.owed ?? []).filter((o) => o.lines.length)
  n.owed = rest.length ? rest : undefined
  return changed
}

/** Why a message has not arrived yet, in everyday words. */
function why(n: Chat) {
  if (n.state === 'Paused' || n.held) {
    return 'it is paused'
  }
  if (n.reloading) {
    return 'it is reloading'
  }
  if (n.question || n.state === 'Waiting for you') {
    return 'a question box is open'
  }
  if (n.trouble) {
    return n.trouble
  }
  if (n.state === 'Working' || n.state === 'Waiting') {
    return 'it is working'
  }
  return n.owed?.length ? 'sent, but its chat does not show it' : 'it has not taken a turn since'
}

/** Keeps since when each message waits and, after two minutes, what the map says about them. */
export function waiting(board: Board, n: Chat, now = Date.now()) {
  // Saved boards of step 1 kept this list as `since`.
  const old: unknown = n.since
  if (old && typeof old === 'object') {
    n.waitingSince ??= Object.fromEntries(
      Object.entries(old).filter((e): e is [string, number] => typeof e[1] === 'number')
    )
    n.since = undefined
  }
  const keys = [
    ...rows(board, n, now).flatMap((r) => (r.wakes ? [r.key] : [])),
    ...(n.news ?? []),
    ...(n.owed ?? []).flatMap((o) => o.lines)
  ]
  const since = Object.fromEntries(keys.map((k) => [k, n.waitingSince?.[k] ?? now]))
  // A line handed over but not shown has waited since before it was handed over.
  for (const o of n.owed ?? []) {
    for (const l of o.lines) {
      since[l] = Math.min(since[l], o.at)
    }
  }
  n.waitingSince = keys.length ? since : undefined
  const count = Object.values(since).filter((at) => now - at >= SHOWN_AFTER).length
  const line = count ? `${count} message${count === 1 ? '' : 's'} waiting: ${why(n)}` : undefined
  const changed = line !== n.undelivered
  n.undelivered = line
  return changed
}

const EVERY = 5000

/** Run at every tick: looks at the parents' chats at its own pace, and never twice at once. */
export function keeper(
  board: () => Board,
  path: (n: Chat) => Promise<string | undefined>,
  update: () => void
) {
  let last = 0,
    busy = false
  return async (now: number) => {
    if (busy || now - last < EVERY) {
      return
    }
    busy = true
    last = now
    try {
      let changed = false
      const parents = () =>
        readBoardFacts(board(), (index) =>
          index.active.filter((n) => !n.helper && !n.observed && isParent(board(), n))
        )
      for (const n of parents()) {
        const file = n.owed?.length ? await path(n).catch(() => undefined) : undefined
        if (file) {
          changed = (await check(board(), n, file, now)) || changed
        }
      }
      // All in one go: each by itself read the whole board anew.
      readBoardFacts(board(), () => {
        for (const n of parents()) {
          changed = waiting(board(), n, now) || changed
        }
      })
      if (changed) {
        update()
      }
    } finally {
      busy = false
    }
  }
}
