import { rooms } from './room-state'
import type { lifetime } from './program-lifetime'
import type { Chat } from './shared'

type Entry = {
  start: () => Pick<ReturnType<typeof lifetime>, 'watchStart'>
  check: () => Promise<string>
  failed: (error: unknown) => void
  update: () => void
}

const checking = new WeakMap<Chat, Entry>()

function begin(n: Chat, entry: Entry) {
  const { id, agent, startSide: side } = n
  const slot = (n.slot ??= rooms.start({ id, agent, side }, Date.now()))
  function leave() {
    rooms.release(slot)
    if (n.slot === slot) {
      n.slot = undefined
    }
  }
  try {
    const client = entry.start()
    if (agent === 'codex') {
      client.watchStart(() => {}, leave)
    }
  } catch (error) {
    leave()
    throw error
  }
}

export function cancelStart(n: Chat) {
  rooms.release(n.slot)
  n.slot = undefined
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
    begin(n, entry)
  }
}

/** Check once, then start or report the refusal. Closing a chat cancels an unfinished check. */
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
    begin(n, entry)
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
