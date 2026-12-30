// What changed in a big state since it was last saved, as small steps that make the old one into
// the new one: only these go to disk between two whole saves (state-journal.ts).
type Key = string | number
type Dict = Record<string, unknown>
/** [place] is gone, [place, value] is new, [list, at, gone, added] is a change inside a list. */
export type Step = [Key[]] | [Key[], unknown] | [Key[], number, number, unknown[]]

const isObject = (v: unknown): v is Dict => !!v && typeof v === 'object'
/** A value as JSON keeps it: nothing in a list, and a number that is none, become null. */
const leaf = (v: unknown) =>
  v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v

/** Only what is its own: every object also answers to toString, constructor and __proto__. */
const own = (v: Dict, key: Key) => (Object.hasOwn(v, key) ? v[key] : undefined)
function put(v: Dict, key: Key, value: unknown) {
  if (key === '__proto__') {
    const plain = { enumerable: true, configurable: true, writable: true }
    Object.defineProperty(v, key, { value, ...plain })
  } else {
    v[key] = value
  }
}

/** Its own copy, as it comes back from the file. Texts are shared, so it costs little memory. */
export function copyOf(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v.map(copyOf)
  }
  if (!isObject(v)) {
    return leaf(v)
  }
  const out: Dict = {}
  for (const key in v) {
    if (v[key] !== undefined) {
      put(out, key, copyOf(v[key]))
    }
  }
  return out
}

function same(old: unknown, now: unknown): boolean {
  if (old === now) {
    return true
  }
  if (!isObject(old) || !isObject(now)) {
    return old === leaf(now)
  }
  if (Array.isArray(old) || Array.isArray(now)) {
    return (
      Array.isArray(old) &&
      Array.isArray(now) &&
      old.length === now.length &&
      old.every((v, i) => same(v, now[i]))
    )
  }
  for (const key in now) {
    if (now[key] !== undefined && !(Object.hasOwn(old, key) && same(old[key], now[key]))) {
      return false
    }
  }
  for (const key in old) {
    if (own(now, key) === undefined) {
      return false
    }
  }
  return true
}

/**
 * Makes `old` equal to `now` and returns the steps that did it. An entry that `pass` takes for
 * settled, before and now, is not looked into: a later comparison without it finds what changed.
 */
export function changes(old: Dict, now: Dict, pass?: (v: unknown) => boolean) {
  const steps: Step[] = []
  /** Where it looks now: one list for the whole way, copied only when something is new there. */
  const place: Key[] = []
  const splice = (list: unknown[], at: number, gone: number, added: unknown[]) => {
    const fresh = added.map(copyOf)
    replace(list, at, gone, fresh)
    steps.push([[...place], at, gone, fresh])
  }
  function inside(list: Dict | unknown[], key: Key, next: unknown) {
    const before = own(list as Dict, key)
    if (before === next) {
      return
    }
    place.push(key)
    if (Array.isArray(before) && Array.isArray(next)) {
      inList(before, next)
    } else if (
      isObject(before) &&
      isObject(next) &&
      !Array.isArray(before) &&
      !Array.isArray(next)
    ) {
      inObject(before, next)
    } else if (before !== leaf(next)) {
      const fresh = copyOf(next)
      put(list as Dict, key, fresh)
      steps.push([[...place], fresh])
    }
    place.pop()
  }
  function inObject(before: Dict, next: Dict) {
    for (const key in next) {
      if (next[key] !== undefined) {
        inside(before, key, next[key])
      }
    }
    for (const key in before) {
      if (own(next, key) === undefined) {
        delete before[key]
        steps.push([[...place, key]])
      }
    }
  }
  const id = (v: unknown) => (isObject(v) ? v.id : undefined)
  function inList(before: unknown[], next: unknown[]) {
    // A list that is kept short loses its oldest entries as new ones come.
    if (before.length && next.length && !same(before[0], next[0]) && id(before[0]) === undefined) {
      const dropped = before.findIndex((v) => same(v, next[0]))
      if (dropped > 0) {
        splice(before, 0, dropped, [])
      }
    }
    const both = Math.min(before.length, next.length)
    let named = 0
    while (named < both && id(next[named]) !== undefined && id(before[named]) === id(next[named])) {
      named++
    }
    // Entries with names that are gone go alone: whoever stands behind them is not written again.
    if (before.length > next.length && named < both && id(before[named]) !== undefined) {
      const there = new Set(next.map(id))
      const stay = before.filter((v, i) => i < named || there.has(id(v)))
      if (stay.length < before.length) {
        // From the end on: so each place still holds when its turn comes.
        for (let end = before.length; end > named; end--) {
          let start = end
          while (start > named && !there.has(id(before[start - 1]))) {
            start--
          }
          if (start < end) {
            steps.push([[...place], start, end - start, []])
            end = start
          }
        }
        replace(before, 0, before.length, stay)
        inList(before, next)
        return
      }
    }
    // Agents and items have names: each is compared with itself, and new ones come at the end.
    let from = 0
    for (; from < named; from++) {
      if (!(pass?.(next[from]) && pass(before[from]))) {
        inside(before, from, next[from])
      }
    }
    while (from < both && same(before[from], next[from])) {
      from++
    }
    let end = 0
    while (
      end < both - from &&
      same(before[before.length - 1 - end], next[next.length - 1 - end])
    ) {
      end++
    }
    if (before.length === next.length) {
      for (; from < next.length - end; from++) {
        inside(before, from, next[from])
      }
    } else {
      splice(before, from, before.length - end - from, next.slice(from, next.length - end))
    }
  }
  inObject(old, now)
  return steps
}

/** splice(...) with every added entry as an argument has a limit; this has none. */
function replace(list: unknown[], at: number, gone: number, added: unknown[]) {
  const rest = list.slice(at + gone)
  list.length = at
  for (const part of [added, rest]) {
    for (const v of part) {
      list.push(v)
    }
  }
}

export function apply(state: Dict, steps: Step[]) {
  for (const [place, ...what] of steps) {
    const key = place.at(-1)!
    let holder = state as Dict
    for (const k of place.slice(0, -1)) {
      holder = own(holder, k) as Dict
    }
    if (what.length === 3) {
      replace(holder[key] as unknown[], what[0], what[1], what[2])
    } else if (what.length) {
      put(holder, key, what[0])
    } else {
      delete holder[key]
    }
  }
}
