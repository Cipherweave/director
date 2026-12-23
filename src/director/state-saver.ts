import { existsSync, readFileSync, statSync } from 'node:fs'
import { heldFile, later, replaceFile } from './file-writer'

/** What to open: the file, or the copy a failed or cut-off save left beside it, if whole and newer. */
export function savedState(path: string) {
  const main = existsSync(path)
  const next = `${path}.next`
  try {
    if (existsSync(next) && (!main || statSync(next).mtimeMs >= statSync(path).mtimeMs)) {
      const copy = JSON.parse(readFileSync(next, 'utf8'))
      if (copy?.board?.nodes) {
        return copy
      }
    }
  } catch {
    // Cut off in the middle of writing: the file itself is the last whole state.
  }
  return main ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}

export type StateSaver = ReturnType<typeof stateSaver>

/** Events mark the state; writes and shutdown drain in order without blocking the main thread. */
export function stateSaver(
  path: string,
  text: () => string,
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
  let last: string | undefined
  let waiters: (() => void)[] = []
  function schedule(ms: number) {
    if (!timer && !cooling && !pending && !closed && changed) {
      timer = setTimeout(write, ms)
    }
  }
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
          const next = text()
          if (next === last) {
            return
          }
          try {
            await replaceFile(path, next, true)
            last = next
            return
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
        if (!misses && gap > wait && !closed) {
          cooling = setTimeout(() => {
            cooling = undefined
            schedule(0)
          }, gap - wait)
        }
        schedule(misses ? Math.min(Math.max(wait, 100) * 2 ** Math.min(misses, 8), 30000) : wait)
      })
  }
  async function flush() {
    const finalText = text()
    clearTimeout(timer)
    clearTimeout(cooling)
    timer = cooling = undefined
    await pending
    clearTimeout(timer)
    clearTimeout(cooling)
    timer = cooling = undefined
    for (let attempt = 0; ; attempt++) {
      try {
        if (finalText !== last) {
          await replaceFile(path, finalText, true)
          last = finalText
        }
        changed = false
        return
      } catch (error) {
        // Closing has no later try: it waits about ten seconds for a held file.
        if (!heldFile(error) || attempt >= (closed ? 15 : 10)) {
          changed = true
          schedule(wait)
          throw error
        }
        await later(Math.min(50 * 2 ** attempt, 1000))
      }
    }
  }
  function request() {
    if (!closed) {
      changed = true
      schedule(wait)
    }
  }
  return {
    request,
    /** Resolves once the state of now is in the file, at the saver's own pace. Never on closing. */
    saved: () =>
      new Promise<void>((resolve) => {
        waiters.push(resolve)
        request()
      }),
    flush,
    async close() {
      closed = true
      await flush()
    },
    idle: () => pending ?? Promise.resolve(),
    get owed() {
      return changed || !!pending
    }
  }
}
