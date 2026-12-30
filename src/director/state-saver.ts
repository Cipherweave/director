import { operation } from './stall-watch'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { heldFile, later, replaceFile } from './file-writer'
import { withChanges } from './state-journal'

/** What to open: the file, or the copy a failed or cut-off save left beside it, if whole and newer. */
export function savedState(path: string, damaged?: (error: unknown) => void) {
  const main = existsSync(path)
  const next = `${path}.next`
  try {
    if (existsSync(next) && (!main || statSync(next).mtimeMs >= statSync(path).mtimeMs)) {
      const text = operation('state read', () => readFileSync(next, 'utf8'))
      const copy = operation('state parse', () => JSON.parse(text))
      if (copy?.board?.nodes) {
        return copy
      }
    }
  } catch (error) {
    damaged?.(error)
    // Cut off in the middle of writing: the file itself is the last whole state.
  }
  return main ? withChanges(path, damaged) : undefined
}

/** How a state goes to disk: at any time the newest one, and at the end the one of that moment. */
export type Store = {
  save: () => Promise<void>
  now: () => unknown
  end: (last: unknown) => Promise<void>
}
/** A small state: its whole text each time it is another one. */
export function wholeText(path: string, text: () => string): Store {
  let last: unknown
  const end = async (next: unknown) => {
    if (next !== last) {
      await replaceFile(path, next as string, true)
      last = next
    }
  }
  return { save: () => end(text()), now: text, end }
}

export type StateSaver = ReturnType<typeof stateSaver>

/** Events mark the state; writes and shutdown drain in order without blocking the main thread. */
export function stateSaver(
  store: Store,
  {
    wait = 1000,
    gap = 0,
    failed
  }: { wait?: number; gap?: number; failed?: (error: unknown) => void } = {}
) {
  let changed = false,
    closed = false,
    misses = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  let cooling: ReturnType<typeof setTimeout> | undefined
  let waiters: (() => void)[] = []
  let closing: Promise<void> | undefined
  /** Whole saves asked for, one after the other; the ordinary ones wait until they are through. */
  let ending: Promise<void> | undefined
  function schedule(ms: number) {
    if (!timer && !cooling && !pending && !ending && !closed && changed) {
      timer = setTimeout(write, ms)
    }
  }
  /** Someone waits for it: soon, and together with whoever asks in the same moment. */
  const pace = () => (waiters.length ? Math.min(wait, 100) : wait)
  function write() {
    timer = undefined
    if (closed || !changed) {
      return
    }
    changed = false
    // Whoever asked before this write finds its state in it; a write that fails is tried again.
    const told = waiters
    waiters = []
    pending = Promise.resolve()
      .then(async () => {
        // Another program often holds the file for a moment: a few short tries, each with the
        // newest state, before it counts as a failed save.
        for (let attempt = 0; ; attempt++) {
          try {
            return await store.save()
          } catch (error) {
            if (!heldFile(error) || attempt >= 4 || closed) {
              throw error
            }
            await later(50 * 2 ** attempt)
          }
        }
      })
      .then(() => {
        misses = 0
        told.forEach((tell) => tell())
      })
      .catch((error: unknown) => {
        changed = true
        waiters = [...told, ...waiters]
        if (misses++ === 0 || !heldFile(error)) {
          failed?.(error)
        }
      })
      .finally(() => {
        pending = undefined
        if (!misses && gap > wait && !closed && !waiters.length) {
          cooling = setTimeout(() => {
            cooling = undefined
            schedule(0)
          }, gap - wait)
        }
        schedule(misses ? Math.min(Math.max(wait, 100) * 2 ** Math.min(misses, 8), 30000) : pace())
      })
  }
  function flush() {
    // What is new from here on is not in `last`: it is saved afterwards, unless this is the end.
    const last = store.now()
    const told = waiters
    changed = false
    waiters = []
    const mine: Promise<void> = (ending ?? Promise.resolve())
      .catch(() => {})
      .then(() => whole(last, told))
      .finally(() => {
        if (ending === mine) {
          ending = undefined
          schedule(pace())
        }
      })
    ending = mine
    return mine
  }
  async function whole(last: unknown, told: (() => void)[]) {
    clearTimeout(timer)
    clearTimeout(cooling)
    timer = cooling = undefined
    await pending
    for (let attempt = 0; ; attempt++) {
      try {
        await store.end(last)
        if (!closed) {
          told.forEach((tell) => tell())
        }
        return
      } catch (error) {
        // Closing has no later try: it waits about ten seconds for a held file.
        if (!heldFile(error) || attempt >= (closed ? 15 : 10)) {
          changed = true
          waiters = [...told, ...waiters]
          throw error
        }
        await later(Math.min(50 * 2 ** attempt, 1000))
      }
    }
  }
  function request() {
    if (!closed) {
      changed = true
      schedule(pace())
    }
  }
  return {
    request,
    /** Resolves once the state of now is safely on disk, soon. Never on closing. */
    saved: () =>
      new Promise<void>((resolve) => {
        waiters.push(resolve)
        // After a failed save the next try keeps its own time.
        if (!misses) {
          clearTimeout(timer)
          clearTimeout(cooling)
          timer = cooling = undefined
        }
        request()
      }),
    /** Everything of now in the store alone; the app may live on, and then goes on saving. */
    flush,
    /** Once: whoever asks again waits for the same save. */
    close() {
      closed = true
      return (closing ??= flush())
    },
    idle: () => pending ?? Promise.resolve(),
    get owed() {
      return changed || !!pending || !!ending
    }
  }
}
