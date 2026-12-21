// When it gets tight: which helper rests for a while, and when it goes on. Pure: the state and
// what is true now go in, what to do comes out. Nothing here ends a command that is running.
import { plan, reserve, type Computer, type Side, type Who } from '../shared/agent-map/resources'
import { APART, FRESH, KEEP } from './room'

/** Under the reserve for this long before a helper is held, and the least time between two. */
const SHORT = 30000
const BETWEEN = 60000
/** Room for this long before one goes on, and how long it is left alone after that. */
const ROOMY = 120000
const SAFE = 600000
/** Percent left at which helpers on a plan rest until its window starts again. */
export const EMPTY = 5
const SHORT_WORDS = 'Paused: memory is short'

export type Helper = Who & {
  id: string
  start: number
  side: Side
  /** Its program is open. */
  open: boolean
  /** Between two steps, with no command, build or helper of its own running. */
  resting: boolean
  /** In a step, and it ended one just now: between two steps again in a moment. */
  quick?: boolean
  /** It waits for an answer of the person: that question must stay on the screen. */
  asks?: boolean
}
export type Hold = {
  id: string
  at: number
  why: 'memory' | 'limits'
  reset?: number
  words: string
}
export type Tight = {
  holds: Hold[]
  /** Since when memory is short, or long enough free to go on. */
  low?: number
  roomy?: number
  held?: number
  resumed?: number
  told?: boolean
  /** When each helper went on again. */
  back: Record<string, number>
}
export const calm = (): Tight => ({ holds: [], back: {} })

/**
 * Memory is short for agents of this side. Ubuntu's agents weigh on Windows only slowly, and most
 * of what Windows uses is the person's own: there they rest only when half the reserve is gone.
 */
export function short(c: Computer, side: Side) {
  const keep = reserve(c)
  const outside = c.windows ?? (c.wsl ? undefined : c.memory)
  return side === 'ubuntu' && c.wsl
    ? c.wsl.free < keep || (outside != null && outside.free < keep / 2)
    : outside != null && outside.free < keep
}

export function tighten(
  before: Tight,
  now: number,
  data: Computer,
  helpers: Helper[],
  /** Whether this helper would be let in now: memory, processor, limits. */
  fits: (h: Helper) => boolean,
  keep = KEEP
) {
  const s: Tight = { ...before, holds: [...before.holds], back: {} }
  const find = (id: string) => helpers.find((h) => h.id === id)
  for (const h of helpers) {
    if (now - (before.back[h.id] ?? -Infinity) < SAFE) {
      s.back[h.id] = before.back[h.id]
    }
  }
  s.holds = s.holds.filter(({ id, at }) => {
    const h = find(id)
    if (h?.open && now - at > 15000) {
      // The person opened it again themselves: it is left alone like any other that goes on.
      s.back[id] = now
      return false
    }
    return !!h
  })
  const hold: Hold[] = []
  /** To be held as soon as the step they are in has ended. */
  const due: Hold[] = []
  const rest = (h: Helper, why: Hold['why'], words: string, reset?: number | null) =>
    (h.resting ? hold : due).push({ id: h.id, at: now, why, words, reset: reset ?? undefined })
  const running = helpers.filter((h) => h.open && !s.holds.some((x) => x.id === h.id))
  const free = running.filter((h) => !h.asks)

  for (const h of free) {
    const limit = plan(data, h)
    // Opened again by the person: theirs to use up, for as long as any that goes on is left alone.
    if (limit && limit.left <= EMPTY && s.back[h.id] == null) {
      const words = `Paused: the ${limit.account} plan is nearly used up (${limit.window})`
      rest(h, 'limits', words, limit.reset)
    }
  }

  const fresh = now - (data.memoryAt ?? data.at) <= FRESH && !!data.memory
  const low = fresh && running.some((h) => short(data, h.side))
  s.low = low ? (before.low ?? now) : undefined
  let tell: string | undefined
  if (s.low == null) {
    s.told = undefined
  } else if (now - s.low >= SHORT && now - (s.held ?? -Infinity) >= BETWEEN) {
    const able = free
      .filter(
        (h) =>
          short(data, h.side) &&
          s.back[h.id] == null &&
          ![...hold, ...due].some((x) => x.id === h.id)
      )
      .toSorted((a, b) => b.start - a.start)
    const next = able.find((h) => h.resting || h.quick)
    // All inside a command: whoever is through with it first.
    for (const h of next ? [next] : able) {
      rest(h, 'memory', SHORT_WORDS)
    }
    if (next?.resting) {
      s.held = now
    } else if (!next && !s.told && !hold.length) {
      s.told = true
      tell = 'Memory is short and no helper can rest right now. Close a program you do not need.'
    }
  }

  const waiting = s.holds
    .map((x) => ({ x, h: find(x.id)! }))
    .filter(({ h }) => fresh && !low && fits(h))
    .toSorted((a, b) => a.h.start - b.h.start)
  const memory = waiting.find(({ x }) => x.why === 'memory')
  s.roomy = memory ? (before.roomy ?? now) : undefined
  const over = waiting.find(({ x, h }) => {
    const limit = plan(data, h)
    return x.why === 'limits' && (limit ? limit.left > keep : x.reset != null && now >= x.reset)
  })
  let resume: string | undefined
  if (over && now - (s.resumed ?? -Infinity) >= APART) {
    resume = over.x.id
  } else if (
    memory &&
    now - s.roomy! >= ROOMY &&
    now - Math.max(s.resumed ?? -Infinity, s.held ?? -Infinity) >= BETWEEN
  ) {
    resume = memory.x.id
  }
  s.holds = [...s.holds.filter((x) => x.id !== resume), ...hold]
  if (resume) {
    s.resumed = now
    s.back[resume] = now
  }
  return { state: s, hold, due, resume, tell }
}

/** One that was due rests now. */
export const took = (s: Tight, h: Hold): Tight => ({
  ...s,
  holds: [...s.holds.filter((x) => x.id !== h.id), h],
  held: h.why === 'memory' ? h.at : s.held
})
