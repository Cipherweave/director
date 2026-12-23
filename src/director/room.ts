// Room for agents: what is free now, less what the programs that still open may take. Nothing else.
import {
  START_COST,
  plan,
  possible,
  type AgentLoad,
  type Computer,
  type Free,
  type Need,
  type Side,
  type Usage,
  type Who
} from '../shared/agent-map/resources'

const mib = 1024 ** 2
/** First guesses, until a few starts were seen on this computer: a heavy step, a Codex. */
const HEAVY_COST = 2560 * mib
export const START_PEAK = 2816 * mib
/** So many of the last starts are remembered: three out of four stayed under what one counts. */
const LAST = 20
/** So many starts must have been seen: one that stopped at its login says nothing. */
const ENOUGH = 5
/** Less than this is not a rise. */
const RISE = 64 * mib
/** The first minute of a program shows how high its start goes; a start nobody sees is gone by then. */
const CALM = 60000
/** One that has not moved yet is given this long; one that keeps rising is at work by then. */
const OPENING = 180000
/** A program is open, and has shown how high it goes, when it rose no further for this long. */
const SHOWN = 20000
/** Share of every limit that stays for the person, in percent. */
export const KEEP = 15
/** Agents that go on after a pause do so this far apart. */
export const APART = 10000
/** A reading older than this is not a reading: no agent starts another on it. */
export const FRESH = 12000

/** One running agent as the readings show it. Its clocks only run while it is measured. */
export type Run = {
  agent?: string
  side: Side
  since: number
  memory: number
  /** The first look at it, and the last that measured it. */
  seen: number
  at?: number
  /** The lowest since it last rose. */
  low: number
  /** How long it has not risen. */
  calm: number
  /** How long since it first rose, and the highest of its first minute. */
  moved?: number
  high: number
  /** It was open once: what it takes from then on is work. */
  opened?: boolean
  /** Its start is seen to the end, and counted. */
  learned?: boolean
}

/** Whether it still opens. One that nobody could measure for three minutes is no longer waited for. */
const opens = (run: Run, now: number) =>
  run.calm < (run.moved == null ? OPENING : SHOWN) && now - (run.at ?? run.seen) < OPENING

/** A sub-agent inside a running program: no program of its own ever shows up for it. */
const inside = (id?: string) => !!id?.startsWith('native:')

/** A start the app let through, until its program is seen running. */
type Flight = { slot: number; at: number; agent?: string; side: Side; id?: string }

/** Who may start: nothing is pushed on a plan nobody knows the state of, or one billed per use. */
export function pushable(c: Computer, who: Who, keep = KEEP) {
  const limit = plan(c, who)
  return !!limit && !limit.stale && limit.left > keep
}

export type HeavyStep = {
  project: string
  waiting: boolean
  memory?: number
  /** What it counts as in all: a plan at first, then what it uses or is known to reach. */
  need?: number
}
/** What one start needs to say about itself beyond its program and model. */
export type Start = Who & { project?: string; side?: Side; copy?: number; id?: string }

/** The one count of the app, for all open projects. Readings go in; what a start needs comes out. */
export function roomBook() {
  const runs = new Map<string, Run>()
  /** The highest start of each program here, how high the last whole ones went, and if one showed it. */
  const starts = new Map<string, { high: number; last: number[]; shown?: boolean }>()
  /** The last two readings of each memory that can be true. */
  const free: Record<keyof Free, Usage[]> = { memory: [], wsl: [], windows: [] }
  /** What the running steps were still counted to take at the last look. */
  let held = 0
  /** What was taken without being held back for it, added up: its last minutes, and the largest jump. */
  const rest: Partial<Record<keyof Free, { last: { at: number; sum: number }[]; jump: number }>> =
    {}
  let flights: Flight[] = []
  let slots = 0
  let looked = 0
  const startsOf = (agent = '', side: Side) => {
    const key = `${agent}:${side}`
    const known = starts.get(key) ?? { high: 0, last: [], shown: false }
    starts.set(key, known)
    return known
  }
  function peak(agent: string | undefined, side: Side) {
    // One whose start nobody saw may be at work since long: it teaches nothing.
    const { high, last } = agent ? startsOf(agent, side) : { high: 0, last: [] }
    if (last.length < ENOUGH) {
      return Math.max(high, agent === 'codex' ? START_PEAK : START_COST)
    }
    // Not the highest ever: one agent that ran a test in its first minute would hold back all others.
    return [...last].sort((a, b) => a - b)[Math.ceil(last.length * 0.75) - 1]
  }
  /** One more look at a program that opens. */
  function follow(run: Run, memory: number, at: number) {
    const passed = Math.min(FRESH, Math.max(0, at - (run.at ?? at)))
    const rose = memory > run.low + RISE
    run.at = at
    run.memory = memory
    run.low = rose ? memory : Math.min(run.low, memory)
    if (run.learned || (run.moved != null && !opens(run, at) && run.moved >= CALM)) {
      return
    }
    if (rose || run.moved != null) {
      run.moved = run.moved == null ? 0 : run.moved + passed
    }
    run.calm = rose && run.moved! < OPENING ? 0 : run.calm + passed
    const known = startsOf(run.agent, run.side)
    known.shown ||= run.moved != null && run.calm >= SHOWN
    if ((run.moved ?? 0) < CALM) {
      run.high = Math.max(run.high, memory)
      known.high = Math.max(known.high, memory)
    } else if (memory > run.high) {
      // Higher later: slow to load, or at work. Nobody can tell, so it proves no start.
      run.high = Infinity
    }
    // A program may pause before its highest: its whole first minute is seen before it teaches.
    if (!opens(run, at) && run.moved != null && run.moved >= CALM && run.high < Infinity) {
      run.learned = true
      known.last = [...known.last, run.high].slice(-LAST)
    }
  }
  /** Half an hour later a jump counts half. */
  function jumps(k: keyof Free, u: Usage, expected: number, at: number) {
    const before = free[k].at(-1)
    const r = (rest[k] ??= { last: [{ at, sum: 0 }], jump: 0 })
    const was = r.last.at(-1)!
    const sum = was.sum + (before ? before.free - u.free - expected : 0)
    r.last = [...r.last.filter((x) => at - x.at <= OPENING), { at, sum }]
    const faded = r.jump * 0.5 ** (Math.max(0, at - was.at) / 1800000)
    r.jump = Math.max(faded, sum - Math.min(...r.last.map((x) => x.sum)))
  }
  const book = {
    /** The person's own settings: percent of the limits kept, and the most agents at once. */
    rules: { keep: KEEP } as { keep: number; most?: number },
    heavy: [] as HeavyStep[],
    runs: runs as ReadonlyMap<string, Run>,
    flying: () => flights.length,
    reading(at: number, agents: AgentLoad[], c: Free = {}) {
      looked = at
      // What was held back for it is no jump: an agent that opens, a step that takes what it plans.
      const planned = heavyNeed(book.heavy)
      let expected = Math.max(0, held - planned)
      held = planned
      const live = new Set<string>()
      for (const a of agents) {
        if (!a.id) {
          continue
        }
        live.add(a.id)
        const since = a.since ?? at
        let run = runs.get(a.id)
        if (!run || (a.since != null && a.since > run.since)) {
          const i = flights.findIndex((f) => since >= f.at && (!f.id || f.id === a.id))
          const [flight] = i === -1 ? [] : flights.splice(i, 1)
          const low = a.measured ? a.memory : Infinity
          const side = a.side ?? 'own'
          run = { agent: flight?.agent, side, since, seen: at, memory: 0, low, calm: 0, high: 0 }
          runs.set(a.id, run)
        }
        if (a.measured) {
          run.low = Math.min(run.low, a.memory)
          expected += run.opened ? 0 : a.memory - run.memory
          follow(run, a.memory, at)
          run.opened ||= !opens(run, at)
        }
      }
      for (const k of ['memory', 'wsl', 'windows'] as const) {
        const u = c[k]
        // One report looked at twice is one reading.
        if (possible(u) && u !== free[k].at(-1)) {
          jumps(k, u, expected, at)
          free[k] = [...free[k].slice(-1), u]
        }
      }
      for (const id of runs.keys()) {
        if (!live.has(id)) {
          runs.delete(id)
        }
      }
      // Its program never came, or is gone. A look that measured nobody says so only after three
      // minutes. A sub-agent keeps its seat until its own end is told.
      const sure = !agents.length || agents.some((a) => a.measured)
      flights = flights.filter((f) => inside(f.id) || at - f.at < (sure ? CALM : OPENING))
    },
    /** A start goes ahead: it takes its place until its program is seen. */
    start({ id, agent, side = 'own' }: Start, at: number) {
      flights.push({
        slot: ++slots,
        at,
        side,
        id,
        agent: inside(id) ? undefined : agent
      })
      return slots
    },
    /** It did not start, or is closed. */
    release(slot?: number) {
      flights = flights.filter((f) => f.slot !== slot)
    },
    /** A replacement takes the name of the chat it follows. */
    transfer(from: string, to: string) {
      for (const f of flights) {
        f.id = f.id === from ? to : f.id
      }
    },
    /** Everything the count needs to know about one more start. */
    need(who: Start, now = Date.now()): Need {
      const growth: Record<Side, number> = { ubuntu: 0, own: 0 }
      const others = [...runs].filter(([id]) => id !== who.id).map(([, run]) => run)
      const coming = flights.filter((f) => !who.id || f.id !== who.id)
      const running = others.length + coming.length
      const agent = inside(who.id) ? undefined : who.agent
      const side = who.side ?? 'own'
      // A guess may be far too small. While the first of a kind has not shown how high it goes, it
      // and the next one count twice. Three minutes at the most: one nobody can measure ends too.
      const kind = (x: { agent?: string; side: Side }) => `${x.agent}:${x.side}`
      const first = new Set(
        [
          ...others.filter((run) => opens(run, looked)).map((r) => ({ ...r, at: r.since })),
          ...coming
        ]
          .filter((x) => x.agent && now - x.at < OPENING && !startsOf(x.agent, x.side).shown)
          .map(kind)
      )
      const takes = (x: { agent?: string; side: Side }) =>
        peak(x.agent, x.side) * (first.has(kind(x)) ? 2 : 1)
      for (const run of others) {
        if (opens(run, looked)) {
          growth[run.side] += Math.max(0, takes(run) - run.memory)
        }
      }
      for (const f of coming) {
        // After a minute the reading of its parent holds a sub-agent's memory.
        growth[f.side] += inside(f.id) && now - f.at >= CALM ? 0 : takes(f)
      }
      const { keep, most } = book.rules
      return {
        ...who,
        peak: takes({ agent, side }),
        growth,
        heavy: heavyNeed(book.heavy),
        jump: {
          memory: rest.memory?.jump,
          wsl: rest.wsl?.jump,
          windows: rest.windows?.jump
        },
        before: { memory: free.memory[0], wsl: free.wsl[0], windows: free.windows[0] },
        first: !running,
        keep,
        seats: most == null ? undefined : Math.max(0, most - running)
      }
    }
  }
  return book
}

/**
 * What the running heavy steps will still take. After its first moments that is nothing, or what is
 * missing to the most it took in its last runs (uses in heavy_fit.go). A waiting one uses nothing.
 */
export function heavyNeed(steps: HeavyStep[]) {
  return steps
    .filter((s) => !s.waiting)
    .reduce((sum, s) => sum + Math.max(0, (s.need ?? HEAVY_COST) - (s.memory ?? 0)), 0)
}
