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
  appBusy?: boolean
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
const mib = 1024 ** 2
const gib = 1024 ** 3
/** Below this even the person's own start is refused first; below the other it is warned about. */
export const MEMORY_REFUSE = 700 * mib
export const MEMORY_WARN = 1536 * mib
/** What one more agent takes until this project's own agents have been measured. */
export const START_COST = 500 * mib

/**
 * Memory that stays free for the person's own programs: a quarter, from 2 to 6 GB. With Ubuntu
 * inside Windows the smaller of the two counts for both: that is where the agents live.
 */
export function reserve(c: Computer) {
  const totals = [c.memory, c.wsl, c.windows].filter((u): u is Usage => !!u).map((u) => u.total)
  if (memoryKeep != null) {
    // The person's own choice in Settings: this share of each memory stays free, at least 512 MB.
    return totals.length ? Math.max(gib / 2, (Math.min(...totals) * memoryKeep) / 100) : 2 * gib
  }
  return totals.length ? Math.max(2 * gib, Math.min(6 * gib, Math.min(...totals) / 4)) : 2 * gib
}

/** Percent of memory the person keeps free for their own programs; undefined = the default rule. */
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
  /** One sequential startup peak, followed by settled agents. */
  peak?: number
  /** Bytes the running agents and the starts on their way will still take. */
  growth?: Partial<Record<Side, number>>
  /** Bytes the running heavy steps will still take, or else the waiting one that is next. */
  heavy?: number
  /** Where the new agent runs. */
  side?: Side
  /** The processor was over the line for a full minute. Not known: one reading decides. */
  busy?: boolean
  /** The start makes a copy of the project of so many bytes. */
  copy?: number
  /** Percent of every limit that stays for the person. */
  keep?: number
  /** Places left under the person's own "at most N agents". */
  seats?: number
}
const gb = (n: number) => `${(n / gib).toFixed(1).replace('.0', '')} GB`

/** Bytes free for new agents in each memory the start touches. Windows and Ubuntu apart. */
export function spare(c: Computer, need: Need = {}) {
  const keep = reserve(c)
  const { ubuntu = 0, own = 0 } = need.growth ?? {}
  const heavy = need.heavy ?? 0
  const side = need.side ?? (c.wsl ? 'ubuntu' : 'own')
  if (!c.wsl) {
    const ram =
      c.windows && c.memory ? (c.windows.free < c.memory.free ? c.windows : c.memory) : c.memory
    return ram ? [{ name: 'memory', bytes: ram.free - keep - ubuntu - own - heavy }] : []
  }
  const rows = []
  if (side === 'ubuntu') {
    rows.push({ name: 'Ubuntu memory', bytes: c.wsl.free - keep - ubuntu - heavy })
  }
  if (c.windows) {
    const above = c.windows.free - keep - own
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
    rows.push({ name: 'Windows memory', bytes })
  }
  return rows
}

/** How many more agents of this kind fit, what stops the next one, and that in a sentence. */
export function fit(c: Computer, need: Need = {}) {
  const size = need.size ?? START_COST
  const caps: { n: number; reason: string; why: string }[] = []
  const memory = spare(c, need)
  if (!memory.length) {
    caps.push({
      n: 0,
      reason: 'memory unavailable',
      why: 'Waiting for a memory reading before starting another agent.'
    })
  }
  for (const { name, bytes } of memory) {
    caps.push({
      n: 1 + Math.floor((bytes - Math.max(size, need.peak ?? size)) / size),
      reason: name,
      why: `Not enough free ${name} for another agent: ${gb(reserve(c))} stays free for your own programs.`
    })
  }
  if (c.appBusy) {
    caps.push({ n: 0, reason: 'app load', why: 'The app is busy. Waiting for it to catch up.' })
  }
  if (need.busy ?? (c.cpu != null && c.cpu >= 91)) {
    caps.push({ n: 0, reason: 'processor', why: 'The processor is fully used. Try again shortly.' })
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
  if (limit && limit.left <= keep) {
    caps.push({ n: 0, reason: 'limits', why: limitWords(limit, keep) })
  } else if (!need.agent && plansEmpty(c, keep)) {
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
  if (data.appBusy) {
    return 'The app is busy. Waiting for it to catch up.'
  }
  if (data.reason === 'processor') {
    return 'The processor is fully used. Try again shortly.'
  }
  if (data.disk && data.disk.free < gib) {
    return 'Free up disk space before starting another agent.'
  }
  const limit = who.agent ? plan(data, who) : undefined
  if (limit && limit.left <= 0) {
    return limitWords(limit, 0)
  }
  return !who.agent && plansEmpty(data) ? 'No usage left on the available plans.' : ''
}

/** A warning (never a refusal) when memory is between 700 MB and 1.5 GB available. */
export function capacityNote(data: Resources, started = 0) {
  const memory = availableMemory(data, started)
  return memory != null && memory >= MEMORY_REFUSE && memory < MEMORY_WARN
    ? 'Memory is getting low: another agent may slow this computer down.'
    : ''
}
