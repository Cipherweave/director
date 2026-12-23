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
}
let last: { at: number; rows: Heavy[] } | undefined

export type OwnedStep = { id: string; name: string; owner: string; waiting: boolean }
/** Those of a known chat, from every host's newest list: Windows and Ubuntu have a queue each. */
const owned = new Map<string, OwnedStep & { at: number; hosts: Set<number> }>()
/** Hosts speak every two seconds. One that is gone keeps nothing running for longer than this. */
const SILENT = 12000

function noteOwned(rows: Heavy[], now: number, host: number) {
  const here = new Set<string>()
  for (const { id, name, owner, waiting } of rows) {
    if (typeof id === 'string' && typeof name === 'string' && typeof owner === 'string' && owner) {
      const hosts = (owned.get(id)?.hosts ?? new Set()).add(host)
      here.add(id)
      owned.set(id, { id, name: plainName(name), owner, waiting: !!waiting, at: now, hosts })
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

/** The end of a step nobody waited for. */
export type StepEnd = {
  id: string
  name: string
  owner: string
  passed: boolean
  at: number
  log?: string
  /** Its line for the agent, from when the app set out to say it. Saved first, then said. */
  out?: { at: number; line: string }
}
/** Every host tells them for a while, a new one also those from before: here each is known once. */
const ended = new Map<string, StepEnd & { seen: number; taken?: boolean }>()
/**
 * Both stand in a message an agent reads, and a file name may hold anything: line breaks, marks nobody
 * sees and quotes would let it look like words of the app. Such a path is left out, not repaired.
 */
const ODD = /[\p{C}\p{Zl}\p{Zp}"]/u
const plainName = (s: string) => s.replace(new RegExp(ODD, 'gu'), '').slice(0, 60)
const plainPath = (v: unknown) =>
  typeof v === 'string' && v && v.length <= 1000 && !ODD.test(v) ? v : undefined
/** More than all hosts can still tell. */
const REMEMBERED = 1000

export function noteEnded(list: unknown, now = Date.now()) {
  for (const e of Array.isArray(list) ? list : []) {
    const fits =
      [e?.id, e?.name, e?.owner].every((v) => typeof v === 'string' && v) &&
      typeof e.passed === 'boolean' &&
      Number.isFinite(e.at) &&
      !ended.has(e.id)
    if (fits) {
      const { id, name, owner, passed, at } = e
      const log = plainPath(e.log)
      ended.set(id, { id, name: plainName(name), owner, passed, at, log, seen: now })
    }
  }
  for (const [id, e] of ended) {
    if (ended.size <= REMEMBERED) {
      break
    }
    if (e.taken) {
      ended.delete(id)
    }
  }
}
export const newEnds = () => [...ended.values()].filter((e) => !e.taken)
export function takeEnd(id: string) {
  const e = ended.get(id)
  if (e) {
    e.taken = true
  }
}
