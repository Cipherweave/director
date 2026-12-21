// Who changes which file. One file has one key however it is written: C:\ and /mnt/c, upper and
// lower case on Windows, a link to it, a path from inside a folder. A thing without a path, such
// as "port 5001", is a name. A folder covers everything in it.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix } from 'node:path'
import type { Board, Chat } from './shared'
import { handedIn, isHelper } from './task'
import { ubuntuShare } from './ubuntu'
import { locating, join } from './claim-locate'

type Task = NonNullable<Chat['task']>
export type Entry = NonNullable<Task['files']>[number]
export type Held = { path: string; who: Chat; since: number }
/** What the rules below ask of the computer; a test can stand in for another system. */
export type Disk = {
  home: string
  /** Capital letters make no difference on any drive. */
  mac?: boolean
  /** The path behind all links, or nothing when it does not exist. */
  real: (path: string) => string | undefined
  /** Where a link points, also when nothing is there yet. */
  link: (path: string) => string | undefined
}
export const LAPSE = 10 * 60_000

const attempt = (read: () => string) => {
  try {
    return read()
  } catch {
    return undefined
  }
}
/** A path as this app opens it: on Windows also one inside Ubuntu, in Ubuntu also one on C:. */
export function hostPath(text: string, win = process.platform === 'win32') {
  const path = normal(text)
  if (win) {
    return path.startsWith('/') && !path.startsWith('//')
      ? ubuntuShare(path)
      : path.replaceAll('/', '\\')
  }
  return path.replace(/^([A-Z]):/, (_, d: string) => `/mnt/${d.toLowerCase()}`)
}
export const local: Disk = {
  home: homedir(),
  mac: process.platform === 'darwin',
  real: (path) => attempt(() => realpathSync.native(hostPath(path))),
  link: (path) =>
    attempt(() => {
      const at = hostPath(path)
      return lstatSync(at).isSymbolicLink() ? readlinkSync(at) : ''
    }) || undefined
}

const isPath = (entry: string) => /^(?:[A-Z]:\/|\/)/.test(entry)
/** One spelling: C:/x for a Windows drive, /x inside Ubuntu, no dots, no slash at the end. */
export function normal(text: string, folder = '/', home = local.home): string {
  let p = text.replace(/^\\\\\?\\(UNC\\)?/i, (_, unc) => (unc ? '\\\\' : ''))
  const drive = /^[a-z]:/i.test(folder)
  if (drive || /^(?:[a-z]:(?:[\\/]|$)|\\\\)/i.test(p)) {
    p = p.replaceAll('\\', '/')
  }
  p = p.replace(/^\/\/wsl(?:\.localhost|\$)\/Ubuntu(?=\/|$)/i, '') || '/'
  if (drive) {
    p = p.replace(/^\/(?:cygdrive\/)?([a-z])(?=\/|$)/i, '$1:')
    p = /^\/(?!\/)/.test(p) ? folder.slice(0, 2) + p : p
  }
  p = p.replace(/^~(?=\/|$)/, () => normal(home))
  if (!/^(?:[a-z]:(?:\/|$)|\/)/i.test(p)) {
    p = `${normal(folder, '/', home)}/${p}`
  }
  p = p.replace(/^\/mnt\/([a-z])(?=\/|$)/, '$1:')
  const root = /^(?:[a-z]:|\/(?=\/[^/]))/i.exec(p)?.[0] ?? ''
  const rest = posix.normalize(`/${p.slice(root.length)}`.replace(/^\/+/, '/'))
  return root.toUpperCase() + (rest === '/' ? rest : rest.replace(/\/$/, ''))
}

/** The spelling an agent or git beside it uses: /mnt/c/x when its own folder starts with a slash. */
export const native = (path: string, beside: string) =>
  beside.startsWith('/') && !beside.startsWith('//') ? hostPath(path, false) : path
/** The file itself behind every link, also one that is still to be made. */
export function locate(text: string, folder: string, disk = local): string {
  const steps = locating(text, folder, disk.home, normal)
  let step = steps.next()
  while (!step.done) {
    step = steps.next(disk[step.value.kind](step.value.path))
  }
  return step.value
}
/** Only for comparing. A name counts the same however its spaces and capitals are written. */
export function key(entry: string, mac = local.mac) {
  const text = isPath(entry) ? normal(entry).normalize('NFC') : entry
  if (!isPath(text)) {
    return text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
  }
  if (/^(?:[A-Z]:|\/\/)/.test(text)) {
    return text.toLowerCase().replace(/[. ]+(?=\/|$)/g, '')
  }
  return mac ? text.toLowerCase() : text
}
export function inside(path: string, folder: string, mac = local.mac) {
  const [p, f] = [key(path, mac), key(folder, mac)]
  return p === f || (isPath(folder) && p.startsWith(f.endsWith('/') ? f : `${f}/`))
}
/** The part of a path under a folder it is in. */
const below = (path: string, folder: string) =>
  normal(path).slice(normal(folder).length).replace(/^\//, '')
const overlap = (a: string, b: string, mac?: boolean) => inside(a, b, mac) || inside(b, a, mac)

/** "Budget.xlsx, chapters/, port 5001": paths in full, names as they are. */
export function readList(text: string, folder: string, disk = local) {
  const parts = text.match(/(?:"[^"]*"|[^,;\n"])+/g) ?? []
  const list = parts.flatMap((part) => {
    // Also "server.ts:120" means the file.
    const item = part
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replace(/(\.[a-z]\w*):\d+(?::\d+)?$/i, '$1')
    if (!item) {
      return []
    }
    if (/^[a-z][\w+.-]+:\/\//i.test(item)) {
      return [item]
    }
    // src/*.ts may be any file in src.
    const path = item.includes('*')
      ? item.slice(0, item.indexOf('*')).replace(/[^\\/]*$/, '')
      : item
    const full = locate(path || '.', folder, disk)
    const named = /\s/.test(path) || /^[\w.-]+:\d+$/.test(path)
    const looks = /[\\/]|^[.~]|\.[a-z]\w{0,9}$/i.test(path)
    return [named && !looks && disk.real(full) === undefined ? item : full]
  })
  return list.filter((a, i) => list.findIndex((b) => key(a, disk.mac) === key(b, disk.mac)) === i)
}

/** A path in a copy, as the same file of the project the copy was made from. */
function original(path: string, nodes: Chat[], mac?: boolean) {
  const copy = nodes.find((n) => n.task?.copy && inside(path, n.task.copy.folder, mac))?.task?.copy
  return copy ? join(normal(copy.from), below(path, copy.folder)) : path
}

/** What an agent has now. A helper lets go when it hands in or is closed, a manager after a while. */
export function holds(board: Board, n: Chat, now: number): Entry[] {
  if (n.archived || n.retired || n.removed || n.task?.waits) {
    return []
  }
  const files = n.task?.files ?? []
  if (!isHelper(n)) {
    return files.filter((f) => now - f.at < LAPSE)
  }
  return handedIn(board, n) ? [] : files
}

type Found = { taken: Held[]; also: Held[] }
/** `virtual`: the project folder a new helper gets a copy of, so its files there are not shared. */
function search(
  boards: Board[],
  ask: { files: string[]; skip: (string | undefined)[]; virtual?: string; before?: number },
  now: number,
  mac?: boolean
): Found {
  const nodes = boards.flatMap((b) => b.nodes)
  const found: Found = { taken: [], also: [] }
  for (const board of boards) {
    for (const who of board.nodes) {
      if (ask.skip.includes(who.id)) {
        continue
      }
      const wait = who.task?.waits
      // One that waits already goes first, or a folder would never come free for it.
      const ahead =
        ask.before !== undefined && wait && wait.since < ask.before && !who.archived && !who.retired
      const entries = ahead ? (who.task!.files ?? []) : holds(board, who, now)
      const own = who.task?.copy
      const busy = own && isHelper(who) && !who.archived && !who.retired && !handedIn(board, who)
      for (const path of ask.files) {
        const shared = !ask.virtual || !inside(path, ask.virtual, mac)
        const same = entries.find((e) => shared && overlap(path, e.path, mac))
        const twin =
          !same &&
          isPath(path) &&
          entries.find(
            (e) =>
              isPath(e.path) &&
              overlap(original(path, nodes, mac), original(e.path, nodes, mac), mac)
          )
        if (same || (busy && shared && inside(path, own.folder, mac))) {
          found.taken.push({ path, who, since: same?.at ?? own!.at })
        } else if (twin) {
          found.also.push({ path, who, since: twin.at })
        }
      }
    }
  }
  return found
}

/**
 * May a helper start on these files? `taken`: it waits. `also`: another copy has the same file,
 * which is allowed and said. `by`: who starts it; they hand over what they have themselves.
 */
export function plan(
  boards: Board[],
  ask: { files: string[]; by: string[]; copyOf?: string; id?: string; since?: number },
  now: number,
  mac = local.mac
) {
  const skip = [ask.id, ...ask.by]
  const before = ask.since ?? Infinity
  return search(boards, { files: ask.files, skip, virtual: ask.copyOf, before }, now, mac)
}

/** Puts files on an agent's list. The first time counts, for a manager the last edit. */
export function take(n: Chat, files: string[], kind: Entry['kind'], now: number, mac = local.mac) {
  n.task ??= { state: 'open', at: now }
  const list = (n.task.files ??= [])
  for (const path of files) {
    const had = list.find((e) => key(e.path, mac) === key(path, mac))
    if (!had) {
      list.push({ path, kind, at: now })
    } else {
      had.kind = kind === 'changed' ? kind : had.kind
      had.at = isHelper(n) ? had.at : now
    }
  }
}
/** A helper starts: the files are its own now, no longer those of the one who handed them over. */
export function begin(n: Chat, files: string[], by: Chat[], now: number, mac = local.mac) {
  for (const giver of by) {
    if (giver.task?.files) {
      giver.task.files = giver.task.files.filter((e) => !files.some((f) => inside(e.path, f, mac)))
    }
  }
  letGo(n)
  take(n, files, 'planned', now, mac)
}
/** At hand in and at close, so that a helper reopened later asks for its files afresh. */
export function letGo(n: Chat) {
  if (n.task) {
    n.task.files = undefined
  }
}
/** The planned files of a new helper, as they are called in its own copy. */
export function intoCopy(files: string[], copy: NonNullable<Task['copy']>, mac = local.mac) {
  return files.map((f) =>
    isPath(f) && inside(f, copy.from, mac) ? join(normal(copy.folder), below(f, copy.from)) : f
  )
}

export type Answer = { held?: string; who?: string; also?: string }
/** Before an edit: a free file joins the agent's list, a taken one is held with words why. */
export function edit(
  boards: Board[],
  n: Chat,
  file: string,
  folder: string,
  now: number,
  disk = local
): Answer {
  const { mac } = disk
  const path = locate(file, folder, disk)
  const home = locate(folder, '/', disk)
  return editLocated(boards, n, path, home, now, mac)
}
export function editLocated(
  boards: Board[],
  n: Chat,
  path: string,
  home: string,
  now: number,
  mac?: boolean
): Answer {
  // Notes and settings of the programs themselves, shared by all their chats.
  if (/\/\.(?:claude|codex)\//.test(path) && !inside(path, home, mac)) {
    return {}
  }
  const copy = n.task?.copy
  if (copy && inside(path, copy.from, mac) && !inside(path, copy.folder, mac)) {
    return {
      held: `${label(path, copy.from)} is in the project's own folder. Change it in your copy: ${native(intoCopy([path], copy, mac)[0], copy.folder)}. If it is not there, ask your manager.`
    }
  }
  const { taken, also } = search(boards, { files: [path], skip: [n.id] }, now, mac)
  const board = boards.find((b) => b.nodes.includes(n))
  const mine = board && holds(board, n, now).find((e) => inside(path, e.path, mac))
  // Two that got it at once: the first goes on, so they never wait for each other.
  const other = taken.find((h) => !mine || h.since < mine.at)
  if (other) {
    const stopped = ['Stopped', 'Paused', 'Failed'].includes(other.who.state)
      ? `It stopped before finishing and keeps its files until resumed or closed. `
      : ''
    const ask = isHelper(n) ? 'your manager' : other.who.name
    return {
      held: `${withWhom([other], home, now)}. ${stopped}Do another part or ask ${ask}.`,
      who: other.who.id
    }
  }
  const known = n.task?.files?.some((e) => key(e.path, mac) === key(path, mac))
  take(n, [path], 'changed', now, mac)
  n.task!.reads = undefined
  return also.length && !known ? { also: alsoText(also, home, now) } : {}
}

export function label(path: string, folder: string) {
  return isPath(path) && inside(path, folder) ? below(path, folder) || 'The whole folder' : path
}
function withWhom(list: Held[], folder: string, now: number, how = 'is with') {
  const lines = list.map((h) => {
    const d = new Date(h.since)
    const day =
      d.toDateString() === new Date(now).toDateString() ? '' : d.toDateString().slice(4, 10)
    const time = [d.getHours(), d.getMinutes()].map((x) => String(x).padStart(2, '0')).join(':')
    return `${label(h.path, folder)} ${how} ${h.who.name} since ${day && `${day}, `}${time}`
  })
  return [...new Set(lines)].join('; ')
}
/** For a start that has to wait, and for one that may go on beside another copy. */
export const waitText = (taken: Held[], folder: string, now: number) =>
  `Waiting: ${withWhom(taken, folder, now)}.`
export const alsoText = (also: Held[], folder: string, now: number) =>
  `${withWhom(also, folder, now, 'is also changed, in another copy, by')}. Both are joined, one after the other.`
