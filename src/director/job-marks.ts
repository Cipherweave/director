// What the main thread was busy with, for the log of standstills. Each of the app's few large jobs
// notes how long it took by itself. Only fixed words, never a name or a text; it costs under a
// thousandth of a millisecond, and nothing looks in from outside, which made standstills longer.
const spent = new Map<string, number>()
/** What the jobs inside the one that runs now have taken: that is theirs, not its own. */
let inside = 0

export function job<T>(name: string, run: () => T): T {
  const start = performance.now()
  const before = inside
  inside = 0
  try {
    return run()
  } finally {
    const all = performance.now() - start
    spent.set(name, (spent.get(name) ?? 0) + all - inside)
    inside = before + all
  }
}

/** The jobs since the last call, the longest first, and what of `total` ms was none of them. */
function of(total: number) {
  const list = [...spent].filter(([, ms]) => ms >= 1).sort((a, b) => b[1] - a[1])
  spent.clear()
  const rest = total - list.reduce((sum, [, ms]) => sum + ms, 0)
  return [
    ...list.map(([name, ms]) => `${name} ${Math.round(ms)} ms`),
    `other ${Math.max(0, Math.round(rest))} ms`
  ].join(', ')
}
export const jobs = { of, forget: () => spent.clear() }
