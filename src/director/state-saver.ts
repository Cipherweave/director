import { heldFile, later, replaceFile } from './file-writer'

export type StateSaver = ReturnType<typeof stateSaver>

/** Events mark the state; writes and shutdown drain in order without blocking the main thread. */
export function stateSaver(
  path: string,
  text: () => string,
  { wait = 1000, gap = 0, failed }: { wait?: number; gap?: number; failed?: (error: unknown) => void } = {}
) {
  let changed = false,
    closed = false,
    misses = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  let cooling: ReturnType<typeof setTimeout> | undefined
  let last: string | undefined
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
    pending = Promise.resolve()
      .then(async () => {
        const next = text()
        if (next !== last) {
          await replaceFile(path, next, true)
          last = next
        }
      })
      .then(() => {
        misses = 0
      })
      .catch((error: unknown) => {
        changed = true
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
        if (!heldFile(error) || attempt >= 10) {
          throw error
        }
        await later(50)
      }
    }
  }
  return {
    request() {
      if (!closed) {
        changed = true
        schedule(wait)
      }
    },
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
