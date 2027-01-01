// The programs tell the map what they do through their hooks. This only listens: nothing is ever
// given back, so no answer can reach a program, hold up a step or wake it.
import type { Hook } from './program-events'

type Read = (f: Hook) => Promise<void>
type Late = { f: Hook; at: number[]; until: number }
const channels = new Map<string, Read>()
/** Claude runs its hooks beside its work, so two may arrive the wrong way round: this long apart at most. */
export const SETTLES = 150

/** By the moment each helper program started: `at` is that moment, then a finer one of its own. */
const before = (a: number[], b: number[]) => a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0)

export function register(token: string, read: Read) {
  let pending: Promise<void> = Promise.resolve()
  let waiting: Late[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  /** When the last turn ended, and the steps that ended: what began before that and comes now is old. */
  let over: number[] | undefined
  const ended = new Set<string>()
  function stale(f: Hook) {
    const step = f.hook_event_name
    if (step === 'PreToolUse' && f.tool_use_id && ended.has(f.tool_use_id)) {
      return true
    }
    if (step.startsWith('PostToolUse') && f.tool_use_id) {
      ended.add(f.tool_use_id)
      if (ended.size > 200) {
        ended.delete(ended.values().next().value!)
      }
    }
    if (f.agent_id || !f.at) {
      return false
    }
    if (step === 'Stop') {
      over = f.at
    }
    return step === 'PreToolUse' && !!over && before(f.at, over) < 0
  }
  const next = (f: Hook) => {
    // Inside the chain: whatever one event does wrong, the others behind it are read all the same.
    pending = pending.then(() => (stale(f) ? undefined : read(f))).catch(() => undefined)
    return pending
  }
  function due() {
    timer = undefined
    waiting.sort((a, b) => before(a.at, b.at))
    // Everything up to the last one that has waited long enough: the earlier ones go with it.
    const now = Date.now()
    const last = waiting.findLastIndex((x) => x.until <= now)
    for (const { f } of waiting.splice(0, last + 1)) {
      void next(f)
    }
    if (waiting.length) {
      timer = setTimeout(due, Math.max(1, Math.min(...waiting.map((x) => x.until)) - now))
    }
  }
  channels.set(token, (f) => {
    if (!Array.isArray(f.at) || !f.at.every(Number.isFinite) || !f.at.length) {
      return next(f)
    }
    waiting.push({ f, at: f.at, until: Date.now() + SETTLES })
    timer ??= setTimeout(due, SETTLES)
    return Promise.resolve()
  })
  return () => {
    clearTimeout(timer)
    waiting = []
    channels.delete(token)
  }
}

/** Hands one event on. It never says anything back. */
/**
 * Claude tells every step by a hook of its own: what a manager's hooks for its rows and its end ask
 * beside it would tell the step twice, a prompt as one more message. Codex has that one hook only.
 */
export function tellsStep(raw: string, mode?: string) {
  if (mode !== 'rows' && mode !== 'finish') {
    return true
  }
  try {
    return !!JSON.parse(raw)?.turn_id
  } catch {
    return false
  }
}

export function signal(token: string | undefined, raw: string): undefined {
  void dispatchHook(token, raw)
}

/** Lets a caller observe when an immediately dispatched hook has been handled. */
export function dispatchHook(token: string | undefined, raw: string): Promise<void> | undefined {
  const channel = token && channels.get(token)
  if (!channel) {
    return
  }
  let frame: Hook
  try {
    frame = JSON.parse(raw)
  } catch {
    return
  }
  // A frame without a step, or with other things where words belong, is none of the programs'.
  const words = [frame?.tool_use_id, frame?.agent_id].every(
    (x) => x == null || typeof x === 'string'
  )
  if (typeof frame?.hook_event_name !== 'string' || !frame.hook_event_name || !words) {
    return
  }
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(frame?.session_id)) {
    return channel(frame)
  }
}
