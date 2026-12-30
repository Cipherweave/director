// Windows moves memory that was not used for a while to the disk. When the app needs it again while
// the disk is busy, everything stands still until it is read back: a few pages took seconds. So the
// app looks at its own large data now and then, a little at a time, and it stays in memory.
type Dict = Record<string, unknown>

/** A slice is over after so many ms, and the next one comes after `every`: 0.2 % of a processor. */
const SLICE = 4
const EVERY = 2000
/** A piece that took this long waited for the disk: it is busy, and this is not the time. */
const SLOW = 40
const REST = 30_000
/** So many entries of a list are one piece. */
const PIECE = 100
/** Characters in half a page of memory or a whole one: every page of a long text is looked at. */
const PAGE = 2048

/** What was read, so that no compiler leaves the reading out. */
let _seen = 0
function look(v: unknown) {
  if (typeof v === 'string') {
    for (let i = 0; i < v.length; i += PAGE) {
      _seen ^= v.charCodeAt(i)
    }
  } else if (v && typeof v === 'object') {
    for (const key in v) {
      look((v as Dict)[key])
    }
  }
}

/** Goes once through all of it and stops after each piece. What changes meanwhile does no harm. */
export function* pieces(v: unknown, deep = 6): Generator<void> {
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      if (deep && v[i] && typeof v[i] === 'object') {
        yield* pieces(v[i], deep - 1)
      } else {
        look(v[i])
      }
      if (i % PIECE === PIECE - 1) {
        yield
      }
    }
  } else if (v && typeof v === 'object') {
    for (const key of Object.keys(v)) {
      const inner = (v as Dict)[key]
      if (deep && Array.isArray(inner)) {
        yield* pieces(inner, deep - 1)
      } else {
        look(inner)
      }
    }
  } else {
    look(v)
  }
}

/** `data`: plain data as it goes to the saved state, asked for anew at each round. */
export function keepWarm(on: () => boolean, data: () => unknown[], every = EVERY) {
  let round: Generator<void> | undefined
  let rest = 0
  const timer = setInterval(() => {
    if (!on()) {
      round = undefined
      return
    }
    let now = performance.now()
    if (now < rest) {
      return
    }
    round ??= pieces(data())
    for (const end = now + SLICE; now < end;) {
      const { done } = round.next()
      const after = performance.now()
      if (after - now > SLOW) {
        rest = after + REST
        return
      }
      now = after
      if (done) {
        round = undefined
        return
      }
    }
  }, every)
  timer.unref?.()
  return () => clearInterval(timer)
}
