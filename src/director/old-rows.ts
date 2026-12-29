// Commands and sub agents that ended long ago. A board in long use has tens of thousands of them, no
// page shows them, and every update walked through all of them. They leave the board for a list of
// their own that no update looks at, and on disk for a file beside the state, one per line. Nothing
// is ever deleted there. First they are safe on disk, only then they leave the board: a crash in
// between leaves one in both places, never in none, and what stands on the board counts.
// Whoever is spoken of again is back at once, as it was: to the rest of the app nobody ever left.
// config/agent-map/old-rows-back.mjs puts all of them back where they were.
import { createReadStream } from 'node:fs'
import { copyFile, open, readFile, rename, rm, stat, statfs } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { readHeld } from './state-journal'
import type { Board, Chat, View } from './shared'

/** Ended this long ago, so nothing of its last moments is still on its way. */
const REST = 60 * 60_000
/** Moved at once, and in how many places of the board: the app does not stand still for them. */
const BATCH = 2000
const PIECES = 150
/** A window takes so many moved places in one update (window-changes.ts, MOVES), even three parts together. */
const PLACES = 3_000_000
/** So much stays free on the disk, or the state itself could not be saved any more. */
const ROOM = 1024 ** 3
/** Fewer are not worth a round. */
const LEAST = 200
/** A session that is reloaded hands on the last ones that ran in it (handover-data.ts). */
const LAST = 30

/** `after`: whom it stood behind on the board, `round`: with whom it left. */
export type Line = { after: string | null; round: number; row: Chat }
/**
 * One that left, as its line in the file: bytes, not objects. Tens of thousands of objects nobody
 * asks for are swapped out to the disk, and each clean-up of the memory then waits to read them
 * back, on a busy disk for many seconds. `was`: the very same one while somebody still holds it.
 */
type Kept = {
  id: string
  key: string
  parent: string | null
  text: Buffer
  from: number
  end: number
  was?: WeakRef<Chat>
}
type Book = { byId: Map<string, Kept>; byKey: Map<string, Kept | Kept[]>; round: number }

const books = new Map<string, Book>()
const valid = /^[0-9a-f-]{36}$/i
export const oldFile = (folder: string, run: string) => join(folder, `old-${run}.jsonl`)

const over = (n: Chat, now: number) =>
  !!n.observed &&
  (n.helper === 'Process' || n.helper === 'Worker' || n.helper === 'Provider') &&
  n.archived === true &&
  !n.retired &&
  !n.question &&
  !n.screen &&
  !n.messages.length &&
  now - (n.end ?? n.start + 24 * REST) > REST

/** Every id that is named in it. A text that only looks like one keeps an entry too many, never too few. */
function named(v: unknown, ids: Set<string>, skip?: ReadonlySet<string>) {
  if (typeof v === 'string') {
    if (v.length === 36) {
      ids.add(v)
    }
  } else if (Array.isArray(v)) {
    for (const x of v) {
      named(x, ids, skip)
    }
  } else if (v && typeof v === 'object') {
    for (const key in v) {
      if (!skip?.has(key)) {
        named((v as Record<string, unknown>)[key], ids, skip)
      }
    }
  }
}
/** Rows keep the list of all who worked on them; it is only asked who of them is still there. */
const OF_ROWS = new Set(['given'])
const OF_AGENTS = new Set(['id', 'eventIds'])
const plain = (name = '') => name.trim().toLowerCase()

/** Who may leave the board now: over, and nobody who stays needs it. In the order of the board. */
export function movable({ board, selected }: Pick<View, 'board' | 'selected'>, now = Date.now()) {
  const { nodes, areas } = board
  const maybe = new Map<string, Chat>()
  const byId = new Map<string, Chat>()
  const twice = new Set<string>()
  for (const n of nodes) {
    if (byId.has(n.id)) {
      twice.add(n.id)
    }
    byId.set(n.id, n)
    if (over(n, now)) {
      maybe.set(n.id, n)
    }
  }
  if (maybe.size < LEAST) {
    return []
  }
  const ids = new Set<string>([...twice, ...(selected ? [selected] : [])])
  named(areas, ids, OF_ROWS)
  // "Bolt: finish the build" waits for an agent only while somebody of that name is there.
  const names = new Set(
    areas.flatMap((a) => a.checks.map((c) => plain(/^([^:]{1,48}):/.exec(c.waits ?? '')?.[1])))
  )
  const lately = new Map<string, number>()
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    if (!maybe.has(n.id)) {
      named(n, ids, OF_AGENTS)
    } else if (names.has(plain(n.name))) {
      ids.add(n.id)
    }
    if (n.observed) {
      let up = byId.get(n.parent ?? '')
      for (let deep = 0; up && deep < 16; deep++) {
        const count = lately.get(up.id) ?? 0
        if (!up.observed && !up.archived && count < LAST) {
          lately.set(up.id, count + 1)
          ids.add(n.id)
        }
        up = byId.get(up.parent ?? '')
      }
    }
  }
  // Whoever stays keeps those it names, above all the one it lives under; the set grows on the way.
  for (const id of ids) {
    const n = maybe.get(id)
    if (n) {
      maybe.delete(id)
      named(n, ids, OF_AGENTS)
    }
  }
  return nodes.filter((n) => maybe.has(n.id))
}

/** Nobody leaves before those that live under it: whoever stays keeps all above it. */
function keepAbove(all: Iterable<Chat>, going: Set<Chat>) {
  const byId = new Map([...going].map((n) => [n.id, n]))
  for (const n of all) {
    if (!going.has(n)) {
      for (let up = byId.get(n.parent ?? ''); up && going.delete(up);) {
        up = byId.get(up.parent ?? '')
      }
    }
  }
}

const lineOf = (k: Pick<Kept, 'text' | 'from' | 'end'>): Line =>
  JSON.parse(k.text.toString('utf8', k.from, k.end))
const rowOf = (k: Kept) => k.was?.deref() ?? lineOf(k).row
const under = (book: Book, key: string) => [book.byKey.get(key) ?? []].flat()

function put(book: Book, kept: Kept) {
  book.byId.set(kept.id, kept)
  const same = under(book, kept.key)
  book.byKey.set(kept.key, same.length ? [...same, kept] : kept)
}
function take(book: Book, kept: Kept) {
  book.byId.delete(kept.id)
  const rest = under(book, kept.key).filter((x) => x !== kept)
  if (rest.length) {
    book.byKey.set(kept.key, rest)
  } else {
    book.byKey.delete(kept.key)
  }
}

function bookOf(text: Buffer, board: Board): Book {
  const latest = new Map<string, Kept>()
  const parents = new Map<string, string>()
  const book: Book = { byId: new Map(), byKey: new Map(), round: 0 }
  for (let from = 0, end; from < text.length; from = end + 1) {
    end = text.indexOf(10, from)
    end = end < 0 ? text.length : end
    try {
      const { round, row } = lineOf({ text, from, end })
      const { id, observed: key } = row
      const parent = row.parent && (parents.get(row.parent) ?? row.parent)
      if (parent) {
        parents.set(parent, parent)
      }
      latest.delete(id)
      latest.set(id, { id, key: key!, parent, text, from, end })
      book.round = Math.max(book.round, round)
    } catch {
      // Cut off by a crash: then its row never left the board.
    }
  }
  const here = new Set(board.nodes.map((n) => n.id))
  latest.forEach((kept) => !here.has(kept.id) && put(book, kept))
  return book
}
const none = (error: unknown): false => {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
    throw error
  }
  return false
}
/** Boards whose file is not read yet, and what was said meanwhile of someone who may stand in it. */
const unread = new Map<string, (() => void)[]>()
/** So many at most; more of the same news of a running one is left out. */
const HELD = 5000
/**
 * Nobody can say yet whether this one left the board: a new row for it would be a second one with
 * another id, and those under it would lose it. So `act` waits until the file is read, in its turn.
 */
export function waitsForOld(board: Board, act: () => void, news = false) {
  const held = unread.get(board.run)
  if (held && !(news && held.length >= HELD)) {
    held.push(act)
  }
  return !!held
}
function read(board: Board, text: Buffer) {
  books.set(board.run, bookOf(text, board))
  const held = unread.get(board.run) ?? []
  unread.delete(board.run)
  held.forEach((act) => act())
}
const wanted = (board: Board) => {
  if (books.has(board.run) || !valid.test(board.run)) {
    return false
  }
  unread.set(board.run, unread.get(board.run) ?? [])
  return true
}
/** Before the first program of this board runs: from then on its late events find everyone. */
export function openOldNow(folder: string, board: Board) {
  if (wanted(board)) {
    let text: Buffer = Buffer.alloc(0)
    try {
      text = readHeld(oldFile(folder, board.run))
    } catch (error) {
      none(error)
    }
    read(board, text)
  }
}
/** The same for a board that is opened while the app runs, and for a file that was held before. */
export async function openOld(folder: string, board: Board) {
  if (wanted(board)) {
    const text = (await readFile(oldFile(folder, board.run)).catch(none)) || Buffer.alloc(0)
    // Closed, or read by another, meanwhile.
    if (unread.has(board.run)) {
      read(board, text)
    }
  }
}
export function closeOld(run: string) {
  books.delete(run)
  unread.delete(run)
}

/** Something is said of one that left: it stands on the board again, with those it lives under. */
export function backOnBoard(board: Board, node: Chat, key: string) {
  const book = books.get(board.run)
  if (!book) {
    return
  }
  for (const kept of under(book, key)) {
    const chain = [kept]
    for (let p = kept.parent, deep = 0; p && deep < 16; deep++) {
      if (p === node.id) {
        // Read first, then moved: whoever cannot be read stays where it is.
        const rows = chain.map(rowOf).toReversed()
        chain.forEach((x) => take(book, x))
        rows.forEach((x) => board.nodes.push(x))
        return rows.at(-1)
      }
      const old = book.byId.get(p)
      if (old) {
        chain.push(old)
      }
      p = (old ?? board.nodes.find((n) => n.id === p))?.parent ?? null
    }
  }
}

/** Moves one part of them; says how many left the board. */
export async function moveOld(folder: string, view: View, now = Date.now()) {
  const { board } = view
  const { run, nodes } = board
  const book = books.get(run)
  const found = book ? movable(view, now) : []
  if (!book || found.length < LEAST) {
    return 0
  }
  // The last ones first: whoever lives under another goes before it or with it.
  const part = new Set<Chat>()
  const may = new Set(found)
  const most = Math.min(PIECES, Math.floor(PLACES / nodes.length))
  for (let i = nodes.length - 1, pieces = 0; i >= 0 && part.size < BATCH; i--) {
    if (may.has(nodes[i])) {
      pieces += part.has(nodes[i + 1]) ? 0 : 1
      if (pieces > most) {
        break
      }
      part.add(nodes[i])
    }
  }
  const round = ++book.round
  const lines: { n: Chat; line: Line; text: string }[] = []
  let text: Buffer
  nodes.forEach((n, i) => {
    if (part.has(n)) {
      const line = { after: nodes[i - 1]?.id ?? null, round, row: n }
      lines.push({ n, line, text: JSON.stringify(line) })
    }
  })
  const file = await open(oldFile(folder, run), 'a+', 0o600)
  try {
    const { size } = await file.stat()
    const last = Buffer.alloc(1)
    // A line that a crash or a full disk cut off ends here.
    const whole =
      !size || ((await file.read(last, 0, 1, size - 1)).bytesRead === 1 && last[0] === 10)
    text = Buffer.from(`${whole ? '' : '\n'}${lines.map((l) => l.text).join('\n')}\n`)
    for (let done = 0; done < text.length;) {
      done += (await file.write(text, done, text.length - done)).bytesWritten
    }
    await file.sync()
  } finally {
    await file.close()
  }
  // Much may have happened meanwhile: only who still may go, and is as it was written.
  if (view.board !== board || board.run !== run || books.get(run) !== book) {
    return 0
  }
  const still = new Set(movable(view, now))
  const gone = new Set<Chat>()
  for (const l of lines) {
    if (still.has(l.n) && l.text === JSON.stringify(l.line)) {
      gone.add(l.n)
    }
  }
  keepAbove(found, gone)
  let from = text[0] === 10 ? 1 : 0
  for (const l of lines) {
    const end = from + Buffer.byteLength(l.text)
    if (gone.has(l.n)) {
      const { id, observed: key, parent } = l.n
      put(book, { id, key: key!, parent, text, from, end, was: new WeakRef(l.n) })
    }
    from = end + 1
  }
  // The same list, not another one: whoever holds it sees the change.
  let to = 0
  for (const n of board.nodes) {
    if (!gone.has(n)) {
      board.nodes[to++] = n
    }
  }
  board.nodes.length = to
  return gone.size
}

/** Of an agent that was put away and is over for long, so many of its last events are enough. */
const EVENTS = 20
/**
 * An event that comes twice comes at once, so the long list of what was heard is only needed while
 * an agent is at work. The lists of those put away were the larger part of what a board remembers.
 */
export function forgetEvents({ nodes }: Board, now = Date.now()) {
  let some = false
  for (const n of nodes) {
    const over = n.archived && !n.screen && n.state !== 'Working'
    if (over && now - (n.end ?? n.start + 24 * REST) > REST && n.eventIds?.length) {
      some ||= n.eventIds.length > EVENTS
      n.eventIds = n.eventIds.length > EVENTS ? n.eventIds.slice(-EVENTS) : n.eventIds
    }
  }
  return some
}

const print = async (path: string) => {
  const hash = createHash('sha256')
  for await (const piece of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    hash.update(piece as Buffer)
  }
  return hash.digest('hex')
}
async function room(path: string) {
  const { bavail, bsize } = await statfs(dirname(path))
  return bavail * bsize
}
async function onDisk(path: string) {
  const file = await open(path, 'r+')
  await file.sync().finally(() => file.close())
}

/**
 * Before the first ones leave, once: the state as it is on disk, with its small file, under another
 * name. Only a copy whose two files belong together counts. True: it is there.
 */
export async function safetyCopy(state: string) {
  const copy = `${state}.before-old-rows`
  if (await stat(copy).then((s) => s.size > 0, none)) {
    return true
  }
  const { size } = await stat(state)
  if (!size || (await room(state)) < size * 4 + ROOM) {
    return false
  }
  const next = `${copy}.next`
  for (let tries = 0; tries < 5; tries++) {
    await copyFile(state, next)
    const small = await copyFile(`${state}.changes`, `${copy}.changes`).then(() => true, none)
    let mark = await print(state)
    if (small) {
      mark = (await readFile(`${copy}.changes`, 'latin1')).slice(0, 64)
      await onDisk(`${copy}.changes`)
    } else {
      await rm(`${copy}.changes`, { force: true })
    }
    if (mark === (await print(next))) {
      await onDisk(next)
      await rename(next, copy)
      return true
    }
  }
  await rm(next, { force: true })
  await rm(`${copy}.changes`, { force: true })
  return false
}

/** Now and then the ones that are over leave the boards. `saved`: resolves once the state is on disk. */
export function clearing(
  state: string,
  views: () => View[],
  act: { update: () => void; saved: () => Promise<void>; log: (line: string) => void },
  { first = 60_000, every = 30 * 60_000, between = 5000, again = 2000 } = {}
) {
  const folder = dirname(state)
  let stopped = false
  let timer = setTimeout(round, first)
  timer.unref?.()
  const own = () => views().filter((v) => !v.terminal && !v.remote)
  const failed = (error: unknown) => act.log(`old rows: ${(error as Error).message}`)
  async function clear(v: View) {
    let moved = 0
    for (let n = 1; n && !stopped && views().includes(v) && (await room(state)) > ROOM;) {
      n = await moveOld(folder, v)
      if (n) {
        moved += n
        act.update()
        // The board without them is on disk before the next ones go.
        await act.saved()
        await new Promise((r) => setTimeout(r, between))
      }
    }
    if (moved) {
      act.log(`old rows: ${moved} moved to a file, ${v.board.nodes.length} stay`)
    }
  }
  async function round() {
    try {
      for (const v of own()) {
        // One whose file could not be read at the start gets another try.
        await openOld(folder, v.board)
      }
      if (own().filter((v) => forgetEvents(v.board)).length) {
        act.update()
      }
      if (own().some((v) => movable(v).length >= LEAST)) {
        await act.saved()
        if (await safetyCopy(state)) {
          for (const v of own()) {
            await clear(v)
          }
        } else {
          act.log(`old rows: no safety copy of ${basename(state)} could be made, none was moved`)
        }
      }
    } catch (error) {
      failed(error)
    } finally {
      if (!stopped) {
        timer = setTimeout(round, every)
        timer.unref?.()
      }
    }
  }
  /** Held or damaged: soon again, then once a minute. What is said meanwhile waits for it. */
  function later(v: View, wait: number) {
    setTimeout(async () => {
      if (stopped || !views().includes(v)) {
        return
      }
      try {
        await openOld(folder, v.board)
        act.log('old rows: the file could be read now')
        act.update()
      } catch {
        later(v, Math.min(60_000, wait * 2))
      }
    }, wait).unref?.()
  }
  return {
    /** Before anything of this board runs. */
    now(v: View) {
      try {
        openOldNow(folder, v.board)
      } catch (error) {
        failed(error)
        later(v, again)
      }
    },
    open: (v: View) =>
      openOld(folder, v.board).catch((error) => {
        failed(error)
        later(v, again)
      }),
    stop() {
      stopped = true
      clearTimeout(timer)
    }
  }
}
