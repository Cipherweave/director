// The processes a session started, as rows for the map: other AI programs it runs
// (`codex exec`, `claude -p`), tasks that detached from it, and its own background tasks.
import type { Frame } from './frame'
import { step } from './activity'
import { beforeSecret, masked } from './masked'
import { plainName, telling, UNKNOWN, type Call, type calls } from './calls'

export type Job = {
  pid: number
  ppid?: number
  /** Start time of the process: tells a reused number from the same process. */
  start?: number
  cmd: string
  /** Detached from the program: its parent is now the session's own process owner. */
  top?: boolean
  /** Started directly by the program (a tool's shell, a server it keeps). */
  child?: boolean
  /** Last line of its output file, when it writes to one. */
  line?: string
}
export type Described = {
  name: string
  model?: string
  /** A worker is another AI program; a task is any other long lived command. */
  kind: 'worker' | 'task'
  agent?: 'claude' | 'codex'
  /** What it was asked or what it runs, for the second row. */
  about: string
}

function words(cmd: string) {
  return cmd.match(/"[^"]*"|'[^']*'|\S+/g)?.map((w) => w.replace(/^["']|["']$/g, '')) ?? []
}
const WRAPPERS = /^(?:node|nodejs|bun|env|nohup|setsid|stdbuf|timeout|time|nice|ionice)$/
const SHELLS = /^(?:bash|sh|zsh|dash|fish)$/
/** Keepers a shell or a tool starts for itself. Not work anyone asked for. */
const DAEMONS = /^(?:ssh-agent|gpg-agent|dirmngr|keyboxd|dbus-daemon|dbus-launch|director)$/
const assigned = (w: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)
const base = (w = '') =>
  w
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(?:exe|js|mjs|cjs|cmd|sh)$/i, '')
function modelArg(args: string[]) {
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-m' || args[i] === '--model') && args[i + 1]) {
      return args[i + 1]
    }
    const m = args[i].match(/^--model=(.+)$/) ?? args[i].match(/^model=["']?([^"']+)/)
    if (m) {
      return m[1]
    }
  }
}
/** The task a worker was given: its longest argument that reads as a sentence. */
function prompt(args: string[]) {
  const text = args.filter((a) => !a.startsWith('-') && /\s/.test(a.trim()) && !assigned(a))
  return step(masked(text.sort((a, b) => b.length - a.length)[0] ?? ''))
}
/** The command a shell was started for, without the wrapper a program puts around it. */
function inner(args: string[]) {
  const c = args.indexOf('-c')
  const script = c === -1 ? '' : (args.slice(c + 1).find((a) => !a.startsWith('-')) ?? '')
  const evaluated = script.match(/\beval\s+(?:'([^']*)|"([^"]*)|(\S.*))/)
  return (evaluated?.[1] ?? evaluated?.[2] ?? evaluated?.[3] ?? script).trim()
}
const short = (text: string) => {
  const safe = masked(text)
  return safe.length > 64 ? `${safe.slice(0, 63).trimEnd()}…` : safe
}

function parse(cmd: string) {
  const w = words(cmd)
  // Skip wrappers: `node /…/codex exec`, `env X=1 codex …`, `setsid -f nohup codex …`.
  let i = 0
  while (
    i < w.length &&
    (WRAPPERS.test(base(w[i])) || assigned(w[i]) || (i > 0 && w[i].startsWith('-')))
  ) {
    i++
  }
  // A program installed as a shell script runs as `bash /…/codex exec …`.
  if (SHELLS.test(base(w[i])) && /^(?:codex|claude)$/.test(base(w[i + 1]))) {
    i++
  }
  return { prog: base(w[i]), rest: w.slice(i + 1) }
}
/** What the map may show of it. Cut before it is taken apart: later nobody sees any more what follows what. */
const shown = (job: Job) => parse(beforeSecret(job.cmd))
/** `codex exec` and `claude -p`: another AI program doing a job by itself. */
export function worker(job: Job): Described | undefined {
  const { prog, rest } = parse(job.cmd)
  const codex = prog === 'codex' && rest.includes('exec')
  const claude = prog === 'claude' && (rest.includes('-p') || rest.includes('--print'))
  if (!codex && !claude) {
    return
  }
  // Only now: it is asked several times for every command of the computer, every two seconds.
  const { rest: seen } = shown(job)
  return {
    name: codex ? 'GPT worker' : 'Claude worker',
    kind: 'worker',
    agent: codex ? 'codex' : 'claude',
    model: modelArg(seen),
    about: prompt(seen)
  }
}
/** Any other long lived command: named by what it runs. Servers the program keeps are not jobs. */
export function describe(job: Job): Described | undefined {
  const found = worker(job)
  if (found) {
    return found
  }
  const { prog } = parse(job.cmd)
  if (!prog || DAEMONS.test(prog) || !(job.top || (job.child && SHELLS.test(prog)))) {
    return
  }
  const seen = shown(job)
  const text = SHELLS.test(seen.prog)
    ? inner(seen.rest) || seen.rest.filter((x) => !x.startsWith('-')).join(' ')
    : [seen.prog, ...seen.rest].join(' ').trim()
  return {
    name: plainName(text),
    kind: 'task',
    // Nothing at all when a secret stands before the program: what is set beside it may be one too.
    about: short(text)
  }
}

/** What Codex puts around a command that may not touch everything. */
const SANDBOX = /^(?:codex-linux-sandbox|bwrap)$/
/**
 * Codex's processes as those of any program: `child` is what it started for a command, without its
 * launcher and its sandbox around it.
 */
function ofCodex(list: Job[]): Job[] {
  const prog = (j: Job) => parse(j.cmd).prog
  const launchers = new Set(
    list.filter((j) => j.child && prog(j) === 'codex' && !worker(j)).map((j) => j.pid)
  )
  const started = new Set<number>()
  for (const j of list) {
    if ((j.child && !launchers.has(j.pid)) || launchers.has(j.ppid ?? -1)) {
      let inside: Job | undefined = j
      for (let n = 0; inside && SANDBOX.test(prog(inside)) && n < 8; n++) {
        const { pid }: Job = inside
        inside = list.find((x) => x.ppid === pid)
      }
      if (inside) {
        started.add(inside.pid)
      }
    }
  }
  return list
    .filter((j) => !launchers.has(j.pid) && !SANDBOX.test(prog(j)))
    .map((j) => ({ ...j, child: started.has(j.pid) }))
}

/** The file of a script. Any other word a process was given may be the value of a variable, a key. */
const SCRIPT = /^[\w.-]{1,40}\.(?:[cm]?[jt]s|py|sh|rb|go|pl|ps1)$/
/** A command that calls its program by a variable says no name: then the process does. */
function ranName(name: string, cmd: string) {
  if (name !== UNKNOWN) {
    return name
  }
  const said = plainName(cmd)
  if (!said.startsWith('Run ')) {
    return said
  }
  // Only its program and the file right after the program's settings: what follows was given to it.
  const [program = '', ...rest] = words(cmd)
  const file = base(rest.find((w) => !/^-./.test(w)))
  const shown = SCRIPT.test(file) ? file : base(program)
  return /^[\w.-]{2,32}$/.test(shown) ? `Run ${shown}` : UNKNOWN
}

const GRACE = 2000
/** Codex tells no end of a command it left running, and no command that runs on is asked for as such. */
const LEFT = 10000
/**
 * Follows the processes a session reports and returns the frames to apply to the map.
 *  - `codex exec` / `claude -p` anywhere below the session: a row at once.
 *  - a process that a command of the agent left running: one row per command, named by it.
 *    Anything else that happens to run below the session is not something the agent started.
 *  - a shell the program started during a tool call that is still alive after every tool call
 *    ended: the program's own background task. A command still in the foreground never shows.
 *  - with `codex`: any command that has run for ten seconds.
 * A row leaves when its process ends. `quiet` = no shell tool call is open right now.
 */
export function jobs(known?: ReturnType<typeof calls>, codex = false) {
  const live = new Map<string, Described & { line: string }>()
  // Shells the program started: whether a tool call was open then, and since when all is quiet.
  const shells = new Map<string, { tool: boolean; quiet?: number }>()
  /** When each process was first in the list. */
  let since = new Map<string, number>()
  let last: Job[] = []
  /** The call each process runs for: known once, it stays until the process ends, however many follow. */
  const bound = new Map<string, Call>()
  const key = (j: Job) => `bg-${j.pid}-${j.start ?? base(words(j.cmd)[0])}`
  return (list: Job[] | undefined, now: number, quiet = true): Frame[] => {
    last = list ? (codex ? ofCodex(list) : list) : last
    since = new Map(last.map((j) => [key(j), since.get(key(j)) ?? now]))
    for (const k of bound.keys()) {
      if (!since.has(k)) {
        bound.delete(k)
      }
    }
    /** Another process with such a line runs for this call: two equal commands are two rows. */
    const taken = (c: Call, cmd: string) =>
      last.some((x) => bound.get(key(x)) === c && String(telling(x.cmd)) === String(telling(cmd)))
    const out: Frame[] = []
    const byPid = new Map(last.map((j) => [j.pid, j]))
    const workers = new Set(last.filter((j) => worker(j)).map((j) => j.pid))
    const under = (j: Job, set: Set<number>) => {
      for (let p = byPid.get(j.ppid ?? -1), n = 0; p && n < 64; p = byPid.get(p.ppid ?? -1), n++) {
        if (set.has(p.pid)) {
          return true
        }
      }
      return false
    }
    // A wrapper script whose only purpose is to run a worker is shown as that worker.
    const wraps = (j: Job) => last.some((x) => workers.has(x.pid) && under(x, new Set([j.pid])))
    // A worker is named by the command of the agent it runs in, when that says what it is for.
    const above = (j: Job) => {
      for (let p: Job | undefined = j, n = 0; p && n < 64; p = byPid.get(p.ppid ?? -1), n++) {
        const call =
          bound.get(key(p)) ??
          (p.child ? known?.shell(p.pid, p.cmd) : p.top ? known?.detached(p.cmd) : undefined)
        if (call) {
          return call
        }
      }
    }
    const shown = new Set<string>()
    const seenShells = new Set<string>()
    for (const j of last) {
      // Where the helper could not leave it out: the waiter for news is no task of the agent.
      const shell =
        /^(\S*\/)?(director --director-hook wait|(ba|da)?sh -c "director --director-hook wait")$/.test(
          j.cmd
        )
          ? undefined
          : describe(j)
      const seen = since.get(key(j)) ?? now
      const before = bound.get(key(j))
      const bare =
        codex && j.child && !shell ? (before ?? known?.ran(j.cmd, seen, taken)) : undefined
      const found =
        shell ??
        // As the agent wrote it: in the process a variable has already become its value, maybe a key.
        (bare && {
          name: ranName(bare.name, j.cmd),
          kind: 'task' as const,
          about: short(bare.command.trim())
        })
      if (!found) {
        continue
      }
      const own =
        bare ?? before ?? (j.top ? known?.detached(j.cmd, seen, taken) : known?.shell(j.pid, j.cmd))
      if (own) {
        bound.set(key(j), own)
      }
      if (known && j.top && found.kind === 'task' && !own) {
        continue
      }
      // One row for a call of the agent, however many processes it has.
      const id = own && found.kind === 'task' ? `call-${own.id}` : key(j)
      if (shown.has(id)) {
        continue
      }
      const around = own ?? (found.kind === 'worker' ? above(j) : undefined)
      const d = {
        ...found,
        name: bare
          ? found.name
          : (around?.name ?? (found.kind === 'worker' && found.about ? found.about : found.name))
      }
      if (d.kind === 'worker' ? under(j, workers) : wraps(j)) {
        continue
      }
      if (d.kind === 'task' && (known || !j.top) && !own?.background) {
        seenShells.add(id)
        let s = shells.get(id)
        if (!s) {
          s = { tool: !quiet || !!own }
          shells.set(id, s)
        }
        s.quiet = quiet ? (s.quiet ?? now) : undefined
        const rests = s.tool && s.quiet != null && now - s.quiet >= GRACE
        if (!live.has(id) && !rests && !(codex && now - seen >= LEFT)) {
          continue
        }
      }
      shown.add(id)
      const output = (j.line ?? '').trim()
      // Only words are worth showing: a progress bar or raw data says nothing to a person.
      const said = /^[{[<]/.test(output) || !/\p{L}{2,}.*\s+.*\p{L}{2,}/u.test(output) ? '' : output
      const line = step(said ? masked(said) : d.about) || 'Working'
      const old = live.get(id)
      if (old?.line === line) {
        continue
      }
      live.set(id, { ...d, line })
      out.push({
        type: 'system',
        subtype: old ? 'task_progress' : 'task_started',
        task_id: id,
        task_type: d.kind === 'worker' ? 'worker' : 'process',
        agent: d.agent,
        status: 'running',
        description: d.name,
        summary: line,
        output: step(masked(said)),
        command: own ? masked(own.command).slice(0, 2000) : d.about,
        model: d.model ?? ''
      } as Frame)
    }
    for (const id of shells.keys()) {
      if (!seenShells.has(id)) {
        shells.delete(id)
      }
    }
    for (const [id, r] of live) {
      if (!shown.has(id)) {
        live.delete(id)
        out.push({
          type: 'system',
          subtype: 'task_notification',
          task_id: id,
          task_type: r.kind === 'worker' ? 'worker' : 'process',
          status: 'completed',
          description: r.name,
          summary: ''
        } as Frame)
      }
    }
    return out
  }
}
