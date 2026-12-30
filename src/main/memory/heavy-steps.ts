// Builds, tests and windows that take turns, as the session hosts list them: one list for all.
export type Heavy = {
  pid: number
  project: string
  waiting: boolean
  memory?: number
  need?: number
  id?: string
  name?: string
  /** The fingerprint of the chat that started it. A host from before does not say it. */
  owner?: string
  /** When it was asked for, in milliseconds. */
  since?: number
}
/** A name may hold anything: line breaks and marks nobody sees are left out. */
const ODD = /[\p{C}\p{Zl}\p{Zp}"]/gu
const plainName = (s: string) => s.replace(ODD, '').slice(0, 60)
let last: { at: number; rows: Heavy[] } | undefined

export type OwnedStep = {
  id: string
  name: string
  owner: string
  waiting: boolean
  since?: number
}
/** Those of a known chat, from every host's newest list: Windows and Ubuntu have a queue each. */
const owned = new Map<string, OwnedStep & { at: number; hosts: Set<number> }>()
/** Hosts speak every two seconds. One that is gone keeps nothing running for longer than this. */
const SILENT = 12000

function noteOwned(rows: Heavy[], now: number, host: number) {
  const here = new Set<string>()
  for (const { id, name, owner, waiting, since } of rows) {
    if (typeof id === 'string' && typeof name === 'string' && typeof owner === 'string' && owner) {
      const hosts = (owned.get(id)?.hosts ?? new Set()).add(host)
      here.add(id)
      const from = Number.isSafeInteger(since) ? { since } : {}
      owned.set(id, {
        id,
        name: plainName(name),
        owner,
        waiting: !!waiting,
        ...from,
        at: now,
        hosts
      })
    }
  }
  for (const [id, step] of owned) {
    if ((step.hosts.has(host) && !here.has(id)) || now - step.at >= SILENT) {
      owned.delete(id)
    }
  }
}

/** Every host sends the whole list, so a new one replaces the old one. */
export function noteHeavy(list: unknown, now = Date.now(), host = 0) {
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
    noteOwned(rows, now, host)
  }
}
/** No host speaks any more: nothing is known to run. */
export const heavySteps = (now = Date.now()) => (last && now - last.at < 30000 ? last.rows : [])
export const ownedSteps = (now = Date.now()): OwnedStep[] =>
  [...owned.values()].filter((s) => now - s.at < SILENT)
