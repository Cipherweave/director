import { rooms } from './room-state'
import type { lifetime } from './program-lifetime'
import type { Chat } from './shared'
export { observedWork } from './room-state'

/** A Codex that says nothing for this long did not open. */
const SILENT = 45000
type Entry = {
  start: () => Pick<ReturnType<typeof lifetime>, 'watchStart'>
  silent: () => void
  update: () => void
  check: () => Promise<string>
  failed: (error: unknown) => void
}
const waiting = new Map<Chat, Entry>()
let timer: ReturnType<typeof setTimeout> | undefined
let checking = false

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
    if (agent !== 'codex') {
      return
    }
    const silence = setTimeout(() => n.slot === slot && entry.silent(), SILENT)
    client.watchStart(
      () => clearTimeout(silence),
      () => {
        clearTimeout(silence)
        leave()
      }
    )
  } catch (error) {
    leave()
    throw error
  }
}

async function next() {
  if (checking || !waiting.size) {
    return
  }
  clearTimeout(timer)
  timer = undefined
  checking = true
  const [n, entry] = waiting.entries().next().value!
  try {
    const reason = await entry.check().catch(() => 'Waiting for a memory reading.')
    if (waiting.get(n) !== entry) {
      return
    }
    if (reason && !n.closing && !n.held && !n.archived && !n.removed) {
      queued(n, `Queued. ${reason}`)
      entry.update()
      timer = setTimeout(next, 3000)
      return
    }
    waiting.delete(n)
    if (!n.closing && !n.held && !n.archived && !n.removed) {
      begin(n, entry)
      entry.update()
    }
  } catch (error) {
    waiting.delete(n)
    entry.failed(error)
  } finally {
    checking = false
    if (!timer) {
      queueMicrotask(next)
    }
  }
}

function queued(n: Chat, line: string) {
  Object.assign(n, { state: 'Starting', coming: 'queued', line, ready: false })
}

export function cancelStart(n: Chat) {
  rooms.release(n.slot)
  n.slot = undefined
  if (waiting.delete(n)) {
    queueMicrotask(next)
  }
}

/** One that has its place opens at once; a Codex without one asks while something else opens. */
export function scheduleStart(n: Chat, entry: Entry) {
  const { own = 0, ubuntu = 0 } = rooms.need({}).growth ?? {}
  if (n.agent === 'codex' && n.slot == null && (waiting.size || own + ubuntu > 0)) {
    scheduleCheckedStart(n, entry)
  } else {
    begin(n, entry)
  }
}

export function scheduleCheckedStart(n: Chat, entry: Entry) {
  waiting.set(n, entry)
  queued(n, 'Waiting for a look at the memory')
  queueMicrotask(next)
}
