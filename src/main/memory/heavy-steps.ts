// Builds, tests and windows that take turns, as the session hosts list them: one list for all.
export type Heavy = {
  pid: number
  project: string
  waiting: boolean
  memory?: number
  need?: number
}
let last: { at: number; rows: Heavy[] } | undefined

/** Every host sends the whole list, so a new one replaces the old one. */
export function noteHeavy(list: unknown, now = Date.now()) {
  if (Array.isArray(list)) {
    const size = (v: unknown) => v === undefined || (typeof v === 'number' && v >= 0)
    const rows = list.filter(
      (h) =>
        Number.isSafeInteger(h?.pid) &&
        typeof h.project === 'string' &&
        size(h.memory) &&
        size(h.need)
    )
    last = { at: now, rows }
  }
}
/** No host speaks any more: nothing is known to run. */
export const heavySteps = (now = Date.now()) => (last && now - last.at < 30000 ? last.rows : [])
