export type Limit = {
  account: string
  window: string
  left: number
  reset: number | null
  resetLabel?: string
  at: number
  out?: number
  stale: boolean
}
export type Usage = { free: number; total: number }
export type Free = Partial<Record<'memory' | 'wsl' | 'windows', Usage>>
/** Which memory a process takes: Ubuntu inside Windows, or the computer's own. */
export type Side = 'ubuntu' | 'own'
export type AgentLoad = {
  name: string
  /** The map row it belongs to, since when it is seen, and whether its memory is really known. */
  id?: string
  since?: number
  measured?: boolean
  side?: Side
  memory: number
  cpu: number
  processes: { pid: number; memory: number; cpu: number }[]
}
export type Computer = {
  at: number
  cpu?: number
  gpu?: number
  /** Every adapter's utilisation, busiest first (Windows). */
  gpus?: number[]
  gpuTemperature?: number
  memory?: Usage
  standby?: number
  zero?: number
  windows?: Usage
  wsl?: Usage & { unused?: number; cache?: number; used?: number }
  compressed?: number
  /** Part of Ubuntu's free memory that Windows has handed over already (its file cache). */
  wslHeld?: number
  /** When the oldest of the memory numbers above was read. */
  memoryAt?: number
  disk?: Usage & { folder?: string }
  diskMBps?: number
  diskDelta?: number
  agents: AgentLoad[]
  limits: Limit[]
}
export type Resources = Computer & { room: number; reason: string; summary: string }
export function percent(usage?: Usage) {
  return usage && usage.total > 0
    ? Math.max(0, Math.min(100, 100 * (1 - usage.free / usage.total)))
    : undefined
}
/** Numbers that can be true. */
export const possible = (u?: Usage): u is Usage =>
  !!u && u.total > 0 && u.free >= 0 && u.free <= u.total
const mib = 1024 ** 2
const gib = 1024 ** 3
/** Below this even the person's own start is refused first; below the other it is warned about. */
export const MEMORY_REFUSE = 700 * mib
export const MEMORY_WARN = 1536 * mib
/** The first guess for one more agent, until some were seen starting on this computer. */
export const START_COST = 500 * mib

/** What always stays free of one memory: a tenth of it, 1 GB at the most. */
export const share = (u: Usage) => Math.min(u.total / 10, gib)
/**
 * What stays free of one memory: that, or more if the rest of this computer was seen to take more at
 * once (that and a fifth, a quarter of it at the most), or the share the person set in Settings if that is more. With
 * Ubuntu inside Windows the smaller total counts for that share in both. The first agent is tried
 * with a part of it, but never inside the person's own share.
 */
export function reserve(c: Computer, k: keyof Free, jump: Jumps = {}, part = 1) {
  const totals = [c.memory, c.wsl, c.windows].filter((u): u is Usage => !!u).map((u) => u.total)
  const u = c[k]
  return Math.max(
    u ? part * share(u) : 0,
    part * Math.min((u?.total ?? 0) / 4, (jump[k] ?? 0) * 1.2),
    totals.length ? (Math.min(...totals) * (memoryKeep ?? 0)) / 100 : 0
  )
}
/** The most each memory lost within three minutes to anything but an agent that opens. */
export type Jumps = Partial<Record<keyof Free, number>>

/** Percent of memory the person keeps free for their own programs; undefined = only what jumps need. */
let memoryKeep: number | undefined
export function keepMemory(percent?: number) {
  memoryKeep =
    typeof percent === 'number' && Number.isFinite(percent) && percent >= 2 && percent <= 50
      ? percent
      : undefined
}

/** Disk that stays free after a project was copied for a new agent. */
export const DISK_KEEP = 5 * gib

/** The agent about to start: its program, and its model when known. */
export type Who = { agent?: string; model?: string }
const ACCOUNTS: Record<string, string> = { claude: 'Claude', codex: 'OpenAI' }
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** A window like "This week, Fable" is only for models of that name. */
function applies(l: Limit, model = '') {
  const name = plain(
    l.window.replace(/^(?:This (?:week|month)|Today|\d+ (?:days|hours|min))(?:, )?/, '')
  )
  return !name || (!!model && plain(model).includes(name))
}

/**
 * The tightest window of the plan this agent will use. An old number still counts as "no more than
 * this" until its window starts again; undefined = nothing is known about that plan.
 */
export function plan(c: Computer, who: Who) {
  const account = ACCOUNTS[who.agent ?? '']
  return c.limits
    .filter(
      (l) =>
        (l.account === account || l.account === `${account} 1`) &&
        applies(l, who.model) &&
        (!l.stale || (l.reset != null && l.reset > c.at))
    )
    .sort((a, b) => a.left - b.left)[0] as Limit | undefined
}

/** What the app knows about the next start and about what is running already. */
export type Need = Who & {
  /** Bytes one more agent takes, with everything it starts. */
  size?: number
  /** The most this start may take while it opens. */
  peak?: number
  /** Nothing runs yet: the first one may always be tried. */
  first?: boolean
  /** Bytes the running agents and the starts on their way will still take. */
  growth?: Partial<Record<Side, number>>
  /** Bytes the running heavy steps will still take. */
  heavy?: number
  /** How much the rest of the computer was seen to take at once. */
  jump?: Jumps
  /** The reading before the last one: the lower of the two counts. */
  before?: Free
  /** Where the new agent runs. */
  side?: Side
  /** The start makes a copy of the project of so many bytes. */
  copy?: number
  /** Percent of every limit that stays for the person. */
  keep?: number
  /** Places left under the person's own "at most N agents". */
  seats?: number
}
const gb = (n: number) => `${(n / gib).toFixed(1).replace('.0', '')} GB`

type Spare = { name: string; keep: number; bytes: number }
/** Bytes free for new agents in each memory the start touches. Windows and Ubuntu apart. */
export function spare(now: Computer, need: Need = {}, part = 1): Spare[] {
  const lower = (k: keyof Free) =>
    now[k] && { ...now[k], free: Math.min(now[k].free, need.before?.[k]?.free ?? Infinity) }
  const c = { ...now, memory: lower('memory'), wsl: lower('wsl'), windows: lower('windows') }
  const keep = (k: keyof Free) => reserve(now, k, need.jump, part)
  const { ubuntu = 0, own = 0 } = need.growth ?? {}
  const heavy = need.heavy ?? 0
  const side = need.side ?? (c.wsl ? 'ubuntu' : 'own')
  if (!c.wsl) {
    const k = c.windows && c.memory && c.windows.free < c.memory.free ? 'windows' : 'memory'
    const ram = c[k]
    const bytes = ram ? ram.free - keep(k) - ubuntu - own - heavy : 0
    const out = c.windows && c.windows.free < MEMORY_REFUSE
    return ram ? [{ name: 'memory', keep: keep(k), bytes: out ? Math.min(0, bytes) : bytes }] : []
  }
  const rows: Spare[] = []
  if (side === 'ubuntu') {
    const bytes = c.wsl.free - keep('wsl') - ubuntu - heavy
    rows.push({ name: 'Ubuntu memory', keep: keep('wsl'), bytes })
  }
  if (c.windows) {
    const above = c.windows.free - keep('windows') - own
    const held = c.wslHeld ?? 0
    // What Ubuntu holds already costs Windows nothing more, so an Ubuntu start that fits in it
    // goes ahead even with Windows under its reserve: refusing it gives Windows nothing back. Past
    // what Ubuntu holds it never opens the reserve, and an agent on Windows itself never does.
    // Windows nearly out (a freeze is close) stops every start.
    const bytes =
      c.windows.free < MEMORY_REFUSE
        ? Math.min(0, above)
        : side === 'ubuntu'
          ? Math.max(0, above) + held - ubuntu - heavy
          : above <= 0
            ? above
            : above - Math.max(0, ubuntu - held) - heavy
    rows.push({ name: 'Windows memory', keep: keep('windows'), bytes })
  }
  return rows
}

/** How many more agents of this kind fit, what stops the next one, and that in a sentence. */
export function fit(c: Computer, need: Need = {}) {
  const size = need.size ?? START_COST
  const caps: { n: number; reason: string; why: string }[] = []
  // Numbers that cannot be true are no reading.
  const wrong = [c.memory, c.wsl, c.windows].some((u) => u && !possible(u))
  const memory = wrong ? [] : spare(c, need)
  if (!memory.length) {
    caps.push({
      n: 0,
      reason: 'memory unavailable',
      why: 'Waiting for a memory reading before starting another agent.'
    })
  }
  const tried = need.first ? spare(c, need, 1 / 2) : []
  for (const [i, { name, bytes, keep }] of memory.entries()) {
    const n = 1 + Math.floor((bytes - (need.peak ?? size)) / size)
    caps.push({
      n: tried[i]?.bytes > 0 ? Math.max(1, n) : n,
      reason: name,
      why: `Not enough free ${name} for another agent: ${gb(keep)} stays free.`
    })
  }
  if (c.disk) {
    const { free } = c.disk
    const left = need.copy == null ? gib : DISK_KEEP
    if (free < left + (need.copy ?? 0)) {
      caps.push({ n: 0, reason: 'disk', why: 'Free up disk space before starting another agent.' })
    } else if (need.copy) {
      caps.push({
        n: Math.floor((free - left) / need.copy),
        reason: 'disk',
        why: ''
      })
    }
  }
  const keep = need.keep ?? 0
  const limit = need.agent ? plan(c, need) : undefined
  // With no share kept nothing waits for a plan: an empty one says so itself, in the program.
  if (keep > 0 && limit && limit.left <= keep) {
    caps.push({ n: 0, reason: 'limits', why: limitWords(limit, keep) })
  } else if (keep > 0 && !need.agent && plansEmpty(c, keep)) {
    caps.push({ n: 0, reason: 'limits', why: 'No usage left on the available plans.' })
  }
  if (need.seats != null) {
    caps.push({
      n: need.seats,
      reason: 'your own limit',
      why: 'The number of agents you allowed is reached.'
    })
  }
  const least = caps.reduce((a, b) => (b.n < a.n ? b : a))
  const room = Math.max(0, least.n)
  return { room, reason: least.reason, why: room ? '' : least.why }
}
function limitWords(l: Limit, keep: number) {
  return l.left <= 0
    ? `No usage left on the ${l.account} plan (${l.window}).`
    : `The ${l.account} plan has ${Math.floor(l.left)}% left (${l.window}); ${keep}% stays for you.`
}

export function assess(c: Computer, need: Need = {}): Resources {
  const { room, reason } = fit(c, need)
  return {
    ...c,
    room,
    reason,
    summary: `Room for ${room} more ${room === 1 ? 'agent' : 'agents'} · ${reason}`
  }
}
/** Every plan with numbers is used up: only then nothing at all can start. */
function plansEmpty(c: Computer, keep = 0) {
  const known = ['claude', 'codex'].map((agent) => plan(c, { agent })).filter((l) => !!l)
  return known.length > 0 && known.every((l) => l.left <= keep)
}
export function alarms(s: Resources) {
  const a = new Map<string, string>()
  for (const [key, v] of Object.entries({
    Memory: percent(s.memory),
    CPU: s.cpu,
    GPU: s.gpu,
    Disk: percent(s.disk)
  })) {
    if (v != null) {
      a.set(key, v >= 90 ? `${key} at ${v.toFixed(1)}%` : '')
    }
  }
  for (const l of s.limits) {
    if (!l.stale) {
      a.set(
        l.account + l.window,
        l.left < 10 ? `${l.account} ${l.window} has ${l.left.toFixed(1)}% left` : ''
      )
    }
  }
  return a
}

function availableMemory(data: Resources, started: number) {
  const free = [data.memory, data.wsl, data.windows]
    .filter((u): u is Usage => !!u)
    .map((u) => u.free)
  return free.length ? Math.min(...free) - started * START_COST : undefined
}

/**
 * Why the person's own start must not go on now ('' = it may). The reserve is theirs to use, so
 * only a computer that is really full stops them. A start by an agent asks `fit`.
 */
export function capacity(data: Resources, started = 0, who: Who = {}) {
  const memory = availableMemory(data, started)
  if (memory == null) {
    return 'Waiting for a memory reading before starting another agent.'
  }
  if (memory < MEMORY_REFUSE) {
    return 'Not enough free memory for another agent.'
  }
  if (data.disk && data.disk.free < gib) {
    return 'Free up disk space before starting another agent.'
  }
  return ''
}

/** A warning (never a refusal) when memory is between 700 MB and 1.5 GB available. */
export function capacityNote(data: Resources, started = 0) {
  const memory = availableMemory(data, started)
  return memory != null && memory >= MEMORY_REFUSE && memory < MEMORY_WARN
    ? 'Memory is getting low: another agent may slow this computer down.'
    : ''
}
