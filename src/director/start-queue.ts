import type { Chat } from './shared'

type Entry = {
  start: () => void
  check: () => Promise<string>
  failed: (error: unknown) => void
  update: () => void
}

const checking = new WeakMap<Chat, Entry>()

export function cancelStart(n: Chat) {
  checking.delete(n)
}

export function scheduleStart(n: Chat, entry: Entry) {
  if (n.held && !n.conversation && n.deferred?.returning === false) {
    n.state = 'Starting'
    scheduleCheckedStart(n, {
      ...entry,
      failed: (error) => {
        n.held = true
        n.state = 'Paused'
        n.line = error instanceof Error ? error.message : 'Could not start.'
      }
    })
  } else {
    entry.start()
  }
}

/** Check the disk once. Closing a chat cancels an unfinished check. */
export async function scheduleCheckedStart(n: Chat, entry: Entry) {
  if (checking.has(n)) {
    return
  }
  checking.set(n, entry)
  try {
    const reason = await entry.check()
    if (checking.get(n) !== entry || n.closing || n.held || n.archived || n.removed || n.retired) {
      return
    }
    if (reason) {
      throw new Error(reason)
    }
    entry.start()
  } catch (error) {
    if (checking.get(n) === entry) {
      entry.failed(error)
    }
  } finally {
    if (checking.get(n) === entry) {
      checking.delete(n)
      entry.update()
    }
  }
}
