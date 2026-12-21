// Reads the transcript a sub agent's program keeps for it, for its page. Read only, in pieces.
import { open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { basePath, transcriptPath } from './program-events'
import { backwards, forwards, lastEnd } from './records'
import { windows } from './runtime'
import type { Chat, SubPage, SubPart, View } from './shared'
import { claudeParts, codexParts, codexStart, type Names } from './sub-turns'

const PAGE = 200
const HEAD = 512 * 1024
const ID = /^[a-z0-9][a-z0-9_-]{0,127}$/i
const DAY = 24 * 60 * 60 * 1000

/** Claude: beside the session's own transcript, subagents/agent-<id>.jsonl. */
async function claudeFile(n: Chat, folder: string) {
  const source = n.transcript
  const host =
    source &&
    (await transcriptPath(n, folder, { session_id: source.session, transcript_path: source.path }))
  if (!host) {
    return
  }
  const base = join(dirname(host), source.session, 'subagents')
  const path = await realpath(join(base, `agent-${n.observed}.jsonl`))
  return path.startsWith(dirname(host) + sep) ? path : undefined
}

/** Codex: a transcript of its own, in the folder of the day it began. */
async function codexFile(n: Chat, folder: string) {
  const base = await realpath(basePath(false, windows && folder.startsWith('/')))
  for (const at of [n.start, n.start - DAY, n.start + DAY]) {
    const d = new Date(at)
    const two = (v: number) => String(v).padStart(2, '0')
    const day = join(base, String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate()))
    const files = await readdir(day).catch(() => [])
    const name = files.find((f) => f.startsWith('rollout-') && f.endsWith(`-${n.observed}.jsonl`))
    const path = name && (await realpath(join(day, name)))
    if (path && path.startsWith(base + sep)) {
      return path
    }
  }
}

export async function childFile(n: Chat, folder: string) {
  if (n.observed && ID.test(n.observed)) {
    return n.agent === 'claude' ? claudeFile(n, folder) : codexFile(n, folder)
  }
}

export async function claudeTask(handle: FileHandle, size: number, n: Chat) {
  const read = await reader(handle, size, n, { own: 'child', parent: 'parent' })
  const task = await firstAsk(handle, size, n, read, 'parent')
  return task?.text.trim().split('\n')[0].slice(0, 80)
}

type Read = (line: string, start: number) => SubPart[]
async function reader(handle: FileHandle, size: number, n: Chat, names: Names): Promise<Read> {
  if (n.agent === 'claude') {
    return (line, start) => claudeParts(line, String(start), names)
  }
  let first = 0
  await forwards(handle, 0, Math.min(size, HEAD), (line) => {
    first = codexStart(line)
    return true
  })
  return (line, start) => codexParts(line, String(start), names, first)
}

/** Its first page with its task, the page before `before`, or what came since `after`. */
export async function subPage(
  n: Chat,
  view: View,
  want: { before?: number; after?: number }
): Promise<SubPage> {
  const parent = view.board.nodes.find((x) => x.id === n.parent)?.name ?? 'Director'
  const nothing = { parts: [], before: 0 }
  const path = await childFile(n, n.folder || view.folder).catch(() => undefined)
  const handle = path && (await open(path, 'r').catch(() => undefined))
  if (!handle) {
    return nothing
  }
  try {
    const stat = await handle.stat()
    const { before, after } = want
    const asked = after ?? before ?? 0
    if (!stat.isFile() || !Number.isSafeInteger(asked) || asked < 0 || asked > stat.size) {
      return nothing
    }
    const read = await reader(handle, stat.size, n, { own: n.name, parent })
    const parts: SubPart[] = []
    const take = (line: string, start: number) => {
      parts.push(...read(line, start))
      return parts.length >= PAGE
    }
    if (after != null) {
      return { parts, before: 0, after: await forwards(handle, after, stat.size, take) }
    }
    const end = before ?? (await lastEnd(handle, stat.size))
    const older: SubPart[][] = []
    let count = 0
    const left = await backwards(handle, end, (line, start) => {
      const found = read(line, start)
      older.push(found)
      count += found.length
      return count >= PAGE
    })
    parts.push(...older.toReversed().flat())
    if (before != null) {
      return { parts, before: left }
    }
    const said = await firstAsk(handle, stat.size, n, read, parent)
    const task = said ?? { key: 'task', at: n.start, from: parent, text: n.name }
    return { parts, task, before: left, after: end }
  } finally {
    await handle.close()
  }
}

async function firstAsk(handle: FileHandle, size: number, n: Chat, read: Read, parent: string) {
  let task: Chat['messages'][number] | undefined
  if (n.agent === 'claude') {
    await forwards(handle, 0, Math.min(size, HEAD), (line, start) => {
      const part = read(line, start)[0]
      if (part && !('ends' in part) && part.from === parent && !part.tool) {
        task = part
      }
      return !!part
    })
  }
  return task
}
