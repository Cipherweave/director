import { operation } from './stall-watch'
// The big state on disk: the store, written whole now and then, and beside it one small file with
// what changed since (director.json.changes). The first line of the small file is the fingerprint
// of the very store it belongs to. So a crash in between, or an older version that wrote the store
// without knowing the small file, makes it void: it is never put on top of another store.
import { job } from './job-marks'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { open, rm, stat } from 'node:fs/promises'
import { apply, changes, copyOf, type Step } from './state-changes'
import { passOver } from './settled'
import { heldFile, replaceFile } from './file-writer'

type Dict = Record<string, unknown>
const beside = (path: string) => `${path}.changes`
const print = () => createHash('sha256')

/** A file held by another program, such as a virus scan at the start, is tried again for two seconds. */
export function readHeld(path: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSync(path)
    } catch (error) {
      if (!heldFile(error) || attempt >= 10) {
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    }
  }
}

/** The small file; empty when there is none. */
function smallFile(path: string) {
  try {
    return readHeld(beside(path)).toString('utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }
    throw error
  }
}

/** The store with its small file on top. A last line that was cut off was never said to be saved. */
export function withChanges(path: string, damaged?: (error: unknown) => void) {
  const bytes = operation('state read', () => readHeld(path))
  const state = operation('state parse', () => JSON.parse(bytes.toString('utf8')))
  const [mark, ...lines] = operation('state read', () => smallFile(path)).split('\n')
  if (mark === print().update(bytes).digest('hex')) {
    try {
      lines.filter(Boolean).forEach((line) => apply(state, JSON.parse(line)))
    } catch (error) {
      damaged?.(error)
      // Cut off by a crash: everything before it is whole.
    }
  }
  return state
}

/** The text of a state in parts: a big one as a single text would hold up the main thread. */
function* parts(v: unknown, deep = 5): Generator<string> {
  if (!v || typeof v !== 'object' || !deep) {
    yield JSON.stringify(v)
    return
  }
  const list = Array.isArray(v)
  let sign = list ? '[' : '{'
  for (const [key, value] of Object.entries(v)) {
    yield list ? sign : `${sign}${JSON.stringify(key)}:`
    yield* parts(value, deep - 1)
    sign = ','
  }
  yield sign === ',' ? (list ? ']' : '}') : list ? '[]' : '{}'
}
async function* pieces(state: Dict, mark: ReturnType<typeof print>) {
  let text = ''
  const bytes = () => {
    const piece = Buffer.from(text)
    text = ''
    mark.update(piece)
    return piece
  }
  for (const part of parts(state)) {
    text += part
    if (text.length > 256 * 1024) {
      yield bytes()
    }
  }
  // No two stores are the same, not even of the same state: spaces and tabs at the end, which JSON
  // does not read. So a small file left behind by an earlier one never fits a later one.
  text += [...randomBytes(4)]
    .map((b) => b.toString(2).padStart(8, '0'))
    .join('')
    .replaceAll('0', ' ')
    .replaceAll('1', '\t')
  yield bytes()
}

/** Of an agent, what only counts on. It goes along with the next real change. */
const CLOCKS = new Set<unknown>(['worked', 'run'])
const isClock = ([place]: Step) => {
  const at = place.indexOf('nodes')
  return at > 0 && CLOCKS.has(place[at + 2])
}

export function journal(
  path: string,
  state: () => object,
  {
    least = 8 * 1024 * 1024,
    every = 30 * 60_000,
    clocks = 60_000,
    again = 60_000,
    failed,
    later
  }: {
    least?: number
    every?: number
    clocks?: number
    again?: number
    /** A whole store that was only due could not be written; everything is in the small file. */
    failed?: (error: unknown) => void
    /** Asks for one more save: this one passed over agents that are long over. */
    later?: () => void
  } = {}
) {
  const pass = later && passOver(later)
  /** What is on disk, or on its way there with `owing`. */
  let kept: Dict = {}
  /** The store the small file belongs to; none before the first whole save and after a failed one. */
  let store: { mark: string; bytes: number; at: number } | undefined
  let size = 0
  let owing = ''
  let real = false
  let wrote = 0
  /** Appends in a row that failed on a held file, and when a whole save that failed is due again. */
  let misses = 0
  let rest = 0
  /** A whole save that failed left its copy: the next start would take it for newer than the small file. */
  let left = false

  async function whole() {
    const before = store
    let written = false
    store = undefined
    let mark = print()
    let bytes = 0
    async function* counted() {
      mark = print()
      bytes = 0
      for await (const piece of pieces(kept, mark)) {
        bytes += piece.length
        yield piece
      }
      written = true
    }
    try {
      await replaceFile(path, counted(), true)
    } catch (error) {
      left = true
      // The small file goes on only with a store that is surely still the old one: the copy was not
      // finished, or it still lies there, so it did not take the place of the store.
      if (!written || (await stat(`${path}.next`).catch(() => undefined))) {
        store = before
      }
      throw error
    }
    left = false
    store = { mark: mark.digest('hex'), bytes, at: Date.now() }
    wrote = store.at
    size = 0
    owing = ''
    real = false
    misses = 0
  }
  async function clean() {
    if (left) {
      await rm(`${path}.next`, { force: true })
      left = false
    }
  }
  async function append() {
    await clean()
    const text = Buffer.from(size ? owing : `${store!.mark}\n${owing}`)
    const file = await open(beside(path), size ? 'r+' : 'w', 0o600)
    try {
      // What an append that failed left behind must not stand before this one.
      await file.truncate(size)
      for (let at = 0; at < text.length;) {
        at += (await file.write(text, at, text.length - at, size + at)).bytesWritten
      }
      await file.sync()
    } finally {
      await file.close()
    }
    size += text.length
    owing = ''
    real = false
    wrote = Date.now()
    misses = 0
  }
  /** Takes over the state of this moment; what is new in it waits in `owing`. */
  function take(now: Dict, all = false) {
    return operation('state save', () =>
      job('saving', () => {
        // Should this fail half way, the steps so far are lost: only a whole save is right then.
        const before = store
        store = undefined
        const steps = changes(kept, now, pass?.next(all || !before))
        if (steps.length) {
          owing += `${JSON.stringify(steps)}\n`
          real ||= !steps.every(isClock)
        }
        store = before
      })
    )
  }
  return {
    /** The copy it compares with. */
    held: () => kept,
    /** The state of this moment, as `end` is to write it. */
    now: () => copyOf(state()),
    async save() {
      take(state() as Dict)
      if (store && (!owing || (!real && Date.now() - wrote < clocks))) {
        return
      }
      if (!store) {
        return whole()
      }
      try {
        await append()
      } catch (error) {
        // The saver tries a held file again in a moment. Whatever else it is: a whole save.
        if (heldFile(error) && ++misses < 5) {
          throw error
        }
        return whole()
      }
      const now = Date.now()
      if (now > rest && (now - store.at > every || size > Math.max(least, store.bytes / 2))) {
        // Everything is on disk already: should this fail, the small file goes on.
        await whole().catch(async (error: unknown) => {
          rest = Date.now() + again
          failed?.(error)
          await clean().catch(() => undefined)
        })
      }
    },
    /** At a clean end the store alone holds everything: an older version can open it. */
    async end(last: unknown) {
      take(last as Dict, true)
      if (store && owing) {
        // First what is quick: Windows may end the app in the middle of the whole save.
        await append().catch(() => undefined)
      }
      if (!store || size || owing) {
        await whole()
      }
      await rm(beside(path), { force: true }).catch(() => undefined)
    }
  }
}
