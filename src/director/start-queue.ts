import { assess } from '../shared/agent-map/resources'
import { rooms } from './room-state'
export { observedWork } from './room-state'
import type { lifetime } from './program-lifetime'
import type { Chat, Sample } from './shared'

// One Codex peak across all tabs, even when the prompt appears almost immediately.
const WINDOW = 20000
type Entry = {
  start: () => Pick<ReturnType<typeof lifetime>, 'watchStart'>
  silent: () => void
  update: () => void
  check: () => Promise<string>
  failed: (error: unknown) => void
}
const waiting = new Map<Chat, Entry>()
type Peak = { node: Chat; slot?: number; timer?: ReturnType<typeof setTimeout>; stopping?: boolean }
let opening: Peak | undefined
const reserved = new Set<Peak>()
let timer: ReturnType<typeof setTimeout> | undefined
let checking = false

export function roomFor(sample: Sample, codex = true) {
  return {
    ...sample,
    ...assess(sample, rooms.need({ agent: codex ? 'codex' : undefined }, Date.now()))
  }
}

export const busyStarting = () => !!opening || waiting.size > 0

function advance(peak: Peak) {
  clearTimeout(peak.timer)
  if (opening === peak) {
    opening = undefined
    queueMicrotask(next)
  }
}

function release(peak: Peak) {
  reserved.delete(peak)
  rooms.peak(peak.node.id)
  advance(peak)
}

function protect(peak: Peak) {
  const wall = Date.now()
  const start = performance.now()
  function check() {
    // A guest clock can step back. Allow one extra window for it to catch up.
    const elapsed = performance.now() - start
    const remaining = Math.min(2 * WINDOW - elapsed, WINDOW - Math.min(elapsed, Date.now() - wall))
    if (remaining > 0) {
      peak.timer = setTimeout(check, Math.ceil(remaining))
    } else {
      release(peak)
    }
  }
  peak.timer = setTimeout(check, WINDOW)
}

function stopping(peak: Peak) {
  if (peak.stopping) {
    return
  }
  peak.stopping = true
  clearTimeout(peak.timer)
  // Give the host time to shut down. A missing close keeps its memory charged.
  peak.timer = setTimeout(() => advance(peak), 5000)
}

function begin(n: Chat, entry: Entry) {
  n.slot ??= rooms.start({ id: n.id, project: n.folder, side: n.startSide }, Date.now())
  if (n.agent !== 'codex') {
    try {
      entry.start()
    } catch (error) {
      rooms.release(n.slot)
      n.slot = undefined
      throw error
    }
    return
  }
  rooms.peak(n.id, { project: n.folder, side: n.startSide })
  const peak: Peak = { node: n, slot: n.slot }
  reserved.add(peak)
  opening = peak
  try {
    const client = entry.start()
    peak.timer = setTimeout(() => {
      stopping(peak)
      entry.silent()
    }, 45000)
    client.watchStart(
      () => {
        if (opening !== peak || peak.stopping) {
          return
        }
        clearTimeout(peak.timer)
        protect(peak)
      },
      () => {
        rooms.release(peak.slot)
        if (n.slot === peak.slot) {
          n.slot = undefined
        }
        release(peak)
      }
    )
  } catch (error) {
    release(peak)
    rooms.release(n.slot)
    n.slot = undefined
    throw error
  }
}

function queued(n: Chat, line: string) {
  Object.assign(n, { state: 'Starting', coming: 'queued', line, ready: false })
}

async function next() {
  if (checking || opening || !waiting.size) {
    return
  }
  timer = undefined
  checking = true
  const [n, entry] = waiting.entries().next().value!
  try {
    const reason = await entry.check().catch(() => 'Waiting for a memory reading.')
    if (waiting.get(n) !== entry) {
      return
    }
    if (n.closing || n.held || n.archived || n.removed) {
      waiting.delete(n)
      return
    }
    if (reason) {
      queued(n, `Queued. ${reason}`)
      entry.update()
      timer = setTimeout(next, 3000)
      return
    }
    waiting.delete(n)
    begin(n, entry)
    entry.update()
  } catch (error) {
    waiting.delete(n)
    entry.failed(error)
  } finally {
    checking = false
    if (!timer && waiting.size) {
      queueMicrotask(next)
    }
  }
}

export function cancelStart(n: Chat) {
  rooms.release(n.slot)
  n.slot = undefined
  if (opening?.node === n) {
    stopping(opening)
  }
  if (!waiting.delete(n) || opening) {
    return
  }
  clearTimeout(timer)
  timer = undefined
  queueMicrotask(next)
}

export function scheduleStart(n: Chat, entry: Entry) {
  if (n.agent !== 'codex' || !busyStarting()) {
    begin(n, entry)
    return
  }
  waiting.set(n, entry)
  queued(n, 'Queued while another Codex session starts')
}

/** A replacement also waits for a fresh reading before opening its second process. */
export function scheduleCheckedStart(n: Chat, entry: Entry) {
  waiting.set(n, entry)
  queued(n, 'Waiting for room to check the replacement conversation')
  queueMicrotask(next)
}
