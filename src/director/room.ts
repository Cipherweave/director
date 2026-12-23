// Room for agents, counted from readings: what the running ones and the starts on their way will
// still take, and who may start next.
import {
  START_COST,
  plan,
  type AgentLoad,
  type Computer,
  type Need,
  type Side,
  type Who
} from '../shared/agent-map/resources'

const mib = 1024 ** 2
const KEPT = 30
/** Fewer measured sizes than this say little: the careful value stays the least that is planned. */
const ENOUGH = 5
export const HEAVY_COST = 2560 * mib
/** 2.75 GB: a Codex chat in a terminal was measured at 2.3 to 2.7 GB while it starts. */
export const START_PEAK = 2816 * mib
/** An agent nobody can measure is taken to be fully grown after this long. */
export const GROWING = 180000
/** A start that never became a running program stops counting. */
const LOST = 60000
const BUSY = 85
/** Share of every limit that stays for the person, in percent. */
export const KEEP = 15
/** Queued agents start this far apart. */
export const APART = 10000
/** A reading older than this is not a reading: no agent starts another on it. */
export const FRESH = 12000

/** The most memory each of the last agents and heavy steps of a project took, newest last. */
export type Sizes = Record<'agents' | 'heavy', Record<string, number[]>>
export const noSizes = (): Sizes => ({ agents: {}, heavy: {} })
export function learn(sizes: Sizes, kind: keyof Sizes, project: string, high: number): Sizes {
  const { [project]: before = [], ...others } = sizes[kind]
  // Written last, so the projects unused for longest go first.
  const rows = [...Object.entries(others).slice(-99), [project, [...before, high].slice(-KEPT)]]
  return { ...sizes, [kind]: Object.fromEntries(rows) }
}
/** What was saved earlier, with anything that is not a size left out. */
export function readSizes(text: string): Sizes {
  const out = noSizes()
  try {
    const saved = JSON.parse(text)
    for (const kind of ['agents', 'heavy'] as const) {
      for (const [project, list] of Object.entries(saved?.[kind] ?? {})) {
        const good = Array.isArray(list) ? list.filter((n) => Number.isFinite(n) && n > 0) : []
        if (good.length) {
          out[kind][project] = good.slice(-KEPT)
        }
      }
    }
  } catch {
    /* Unreadable: start from the careful values. */
  }
  return out
}
export function typical(sizes: Sizes, kind: keyof Sizes, project = '') {
  const careful = kind === 'agents' ? START_COST : HEAVY_COST
  const list = (sizes[kind][project] ?? []).toSorted((a, b) => a - b)
  if (!list.length) {
    return { size: careful, peak: careful, seen: 0 }
  }
  const mid = list.length >> 1
  const median = list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2
  const peak = list.at(-1)!
  return {
    size: list.length < ENOUGH ? Math.max(careful, median) : median,
    peak,
    seen: list.length
  }
}

/** One running agent as the readings show it. */
export type Run = {
  project: string
  side: Side
  since: number
  memory: number
  high: number
  cpu: number
  measured: boolean
  at: number
}
/**
 * Bytes it will still take: the gap up to `size` while it is young, fading out over the second half
 * of GROWING when measured, over all of it when not. A measured agent that has run for GROWING has
 * settled: what it holds is in the free memory reading already.
 */
export function growth(run: Run, size: number, now: number) {
  const age = now - run.since
  // A measured agent keeps its whole gap through the first half of GROWING (startup, restarts and
  // replacements are young by definition), then gives it back linearly. An unmeasured one has no
  // reading to trust, so it fades from the first second.
  if (!run.measured) {
    return size * Math.max(0, 1 - age / GROWING)
  }
  const left = Math.min(1, Math.max(0, (2 * (GROWING - age)) / GROWING))
  return Math.max(0, size - run.memory) * left
}

/** A start the app let through, until its program is seen running. */
export type Flight = {
  slot: number
  at: number
  project: string
  side: Side
  reading?: number
  id?: string
  /** A Codex program on its way: it takes START_PEAK while it starts. */
  codex?: boolean
}

/** Over 85% without a break for a full minute. One reading below it, or a gap, starts afresh. */
export function processor() {
  let since: number | undefined
  let last = 0
  return (at: number, cpu?: number) => {
    if (cpu != null) {
      since =
        cpu > BUSY ? (since != null && at >= last && at - last <= 30000 ? since : at) : undefined
      last = at
    }
    return since != null && at - last <= 30000 && last - since >= 60000
  }
}

/** Who may start: nothing is pushed on a plan nobody knows the state of, or one billed per use. */
export function pushable(c: Computer, who: Who, keep = KEEP) {
  const limit = plan(c, who)
  return !!limit && !limit.stale && limit.left > keep
}

export type Queued = { id: string; at: number; why: string }
/** The next queued start: the oldest one nothing stops, some time after the last start. */
export function nextStart(queue: Queued[], last: number, now: number) {
  return now - last < APART
    ? undefined
    : queue.filter((q) => !q.why).toSorted((a, b) => a.at - b.at)[0]
}
export function place(queue: Queued[], id: string) {
  const list = queue.toSorted((a, b) => a.at - b.at)
  const n = list.findIndex((q) => q.id === id)
  return n === -1 ? '' : `Waiting for room, ${n + 1} of ${list.length}. ${list[n].why}`.trim()
}

export type HeavyStep = { project: string; waiting: boolean; memory?: number; need?: number }
/** What one start needs to say about itself beyond its program and model. */
export type Start = Who & { project?: string; side?: Side; copy?: number; id?: string }

/** The one count of the app, for all open projects. Readings go in; what a start needs comes out. */
export function roomBook(sizes = noSizes()) {
  const runs = new Map<string, Run>()
  const peaks = new Map<string, Start>()
  const claimed = new Set<string>()
  const cpu = processor()
  let flights: Flight[] = []
  let busy = false
  let slots = 0
  const book = {
    sizes,
    peak(id: string, who?: Start) {
      if (who) {
        peaks.set(id, who)
      } else {
        peaks.delete(id)
      }
    },
    transfer(from: string, to: string) {
      for (const f of flights) {
        if (f.id === from) {
          f.id = to
        }
      }
      const peak = peaks.get(from)
      if (peak) {
        peaks.delete(from)
        peaks.set(to, peak)
      }
    },
    /** The person's own settings: percent of the limits kept, and the most agents at once. */
    rules: { keep: KEEP } as { keep: number; most?: number },
    heavy: [] as HeavyStep[],
    /** Which project (folder) a map row belongs to; set by the app. */
    project: (_id: string): string | undefined => undefined,
    runs: runs as ReadonlyMap<string, Run>,
    flying: () => flights.length,
    /** Takes a fresh reading. True when a size was learned, so the sizes are worth saving. */
    reading(at: number, agents: AgentLoad[], load?: number) {
      busy = cpu(at, load)
      const live = new Set<string>()
      for (const a of agents) {
        if (!a.id) {
          continue
        }
        live.add(a.id)
        const prior = runs.get(a.id)
        const old = prior && (a.since == null || a.since <= prior.since) ? prior : undefined
        if (!old) {
          claimed.delete(a.id)
        }
        // For a moment without numbers it keeps its last ones.
        const memory = a.measured ? a.memory : (old?.memory ?? 0)
        runs.set(a.id, {
          project: book.project(a.id) ?? old?.project ?? '',
          side: a.side ?? 'own',
          since: old?.since ?? a.since ?? at,
          memory,
          high: Math.max(old?.high ?? 0, memory),
          cpu: a.measured ? a.cpu : (old?.cpu ?? 0),
          measured: !!a.measured || !!old?.measured,
          at
        })
      }
      settle(at, live)
      return finish(at, live)
    },
    /** A start goes ahead: it takes its place until its program is seen. */
    start(who: Start, at: number, reading?: number) {
      const { project = '', side = 'own' } = who
      if (who.id) {
        claimed.delete(who.id)
      }
      // A native helper runs inside the program that asked for it: no program starts for it.
      const codex = who.agent === 'codex' && !who.id?.startsWith('native:')
      flights.push({ slot: ++slots, at, project, side, reading, id: who.id, codex })
      return slots
    },
    /** It did not start, or is closed: by its slot, or by the time of the reading it got. */
    release(key?: number) {
      const i = flights.findIndex((f) => f.slot === key || f.reading === key)
      if (key != null && i !== -1) {
        flights.splice(i, 1)
      }
    },
    /** Everything the count needs to know about one more start. */
    need(who: Start, now: number): Need {
      const still: Record<Side, number> = { ubuntu: 0, own: 0 }
      // An agent holds about 300 MB after opening; START_COST is that with a margin. The learned
      // sizes are the most each agent ever took, builds and tests included (middle 2.45 GB), and
      // those are counted by their own heavy tickets. So they are kept in the file and charge nobody.
      const size = START_COST
      for (const [id, run] of runs) {
        if (id === who.id) {
          continue
        }
        still[run.side] += peaks.has(id)
          ? Math.max(0, START_PEAK - run.memory)
          : growth(run, size, now)
      }
      // Codex starts go one at a time, so those not yet marked share one starting peak on each side.
      // Charged one each, a few started by hand would wait for each other for good.
      const peaking = new Set<Side>()
      // The one asking is that start itself, so beside a Codex the others count as any agent.
      if (who.agent === 'codex' && !who.id?.startsWith('native:')) {
        peaking.add(who.side ?? 'own')
      }
      for (const f of flights) {
        if (f.id === who.id && who.id) {
          continue
        }
        const marked = !!f.id && peaks.has(f.id)
        const shared = !marked && !!f.codex && !peaking.has(f.side)
        if (shared) {
          peaking.add(f.side)
        }
        still[f.side] += marked || shared ? START_PEAK : size
      }
      for (const [id, start] of peaks) {
        if (id !== who.id && !runs.has(id) && !flights.some((f) => f.id === id)) {
          still[start.side ?? 'own'] += START_PEAK
        }
      }
      const { keep, most } = book.rules
      return {
        ...who,
        size,
        peak: who.agent === 'codex' ? START_PEAK : undefined,
        growth: still,
        heavy: heavyNeed(book.sizes, book.heavy),
        busy,
        keep,
        seats:
          most == null
            ? undefined
            : Math.max(
                0,
                most -
                  [...runs.keys()].filter((id) => id !== who.id).length -
                  flights.filter((f) => !who.id || f.id !== who.id).length
              )
      }
    }
  }
  /** Each start on its way becomes the first program that appeared after it, once. */
  function settle(at: number, live: Set<string>) {
    const fresh = [...runs]
      .filter(([id]) => live.has(id) && !claimed.has(id))
      .toSorted(([, a], [, b]) => a.since - b.since)
    flights = flights.filter((f) => {
      const i = fresh.findIndex(([id, run]) => run.since >= f.at && (!f.id || id === f.id))
      if (i === -1) {
        return !!f.id || at - f.at < LOST
      }
      const [[id, run]] = fresh.splice(i, 1)
      claimed.add(id)
      run.project ||= f.project
      return false
    })
  }
  /** Those that ended teach the size of their project, if they ran long enough to show it. */
  function finish(at: number, live: Set<string>) {
    let learned = false
    for (const [id, run] of runs) {
      if (live.has(id)) {
        continue
      }
      if (run.measured && run.at - run.since >= GROWING && run.high >= 50 * mib) {
        book.sizes = learn(book.sizes, 'agents', run.project, run.high)
        learned = true
      }
      runs.delete(id)
      claimed.delete(id)
    }
    return learned
  }
  return book
}

/**
 * What the running heavy steps will still take. A waiting one uses nothing: its host starts it only
 * when its memory is there. Once nothing runs it is next, so the largest one is held for it.
 */
export function heavyNeed(sizes: Sizes, steps: HeavyStep[]) {
  let waiting = 0
  let running = 0
  let runs = false
  for (const s of steps) {
    // Its host learns every command by itself; only an older one leaves the size open.
    const size = s.need ?? typical(sizes, 'heavy', s.project).size
    if (s.waiting) {
      waiting = Math.max(waiting, size)
    } else {
      runs = true
      running += Math.max(0, size - (s.memory ?? 0))
    }
  }
  return runs ? running : waiting
}
