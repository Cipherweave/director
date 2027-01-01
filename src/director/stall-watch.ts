import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Worker } from 'node:worker_threads'

// Only these fixed operation names cross into the watcher.
const operations = [
  '',
  'state read',
  'state parse',
  'state save',
  'WebSocket setup',
  'relay timer',
  'workspace timer',
  'memory watch',
  'clipboard',
  'window call'
] as const

const activeOperation = new Int32Array(new SharedArrayBuffer(4))

let completed = { name: '', ms: 0 }

export function operation<T>(name: (typeof operations)[number], run: () => T): T {
  const start = clock()
  const previous = Atomics.exchange(activeOperation, 0, operations.indexOf(name))
  try {
    return run()
  } finally {
    Atomics.store(activeOperation, 0, previous)
    const ms = clock() - start
    if (ms >= 1000 && ms > completed.ms) completed = { name, ms }
  }
}

// The last call out of JavaScript (file and program calls that wait), readable from the watching
// thread while the main thread sits inside it, where no pause can reach.
const text = Buffer.from(new SharedArrayBuffer(600))
const call = new Int32Array(new SharedArrayBuffer(12)) // [bytes of text, 1 while inside, version]
/** [start of the noted call, longest one: ms, its end, bytes of its words, processor time of the
 *  main thread at the last beat (-1: the system does not say), the beat before what `made` tells,
 *  the beat before the last standstill as the main thread itself measured it, how long that was] */
const times = new Float64Array(new SharedArrayBuffer(72))
const longest = Buffer.from(new SharedArrayBuffer(80))
/** What the last standstill was made of (job-marks.ts), and how many bytes that is. */
const made = Buffer.from(new SharedArrayBuffer(600))
const size = new Int32Array(new SharedArrayBuffer(4))
/** A shorter call explains no standstill: only one this long is kept. */
const LONG = 50
/** Milliseconds by a clock that both threads share and nobody sets: Ubuntu under Windows puts its
 *  time of day back by a second or two every half minute, and a standstill then was not seen. */
const clock = () => Number(process.hrtime.bigint()) / 1e6
let ticked = 0
/** Free memory of Ubuntu and when it was read; only the main thread's readings know it. */
const ubuntu = new Float64Array(new SharedArrayBuffer(16))
export function noteMemory(free: number | undefined, at: number) {
  if (free != null) {
    ubuntu[0] = free
    ubuntu[1] = at
  }
}

const CALLS = [
  [fs, 'file check', 'accessSync existsSync lstatSync realpathSync statSync'],
  [fs, 'file read', 'openSync readdirSync readFileSync readSync'],
  [fs, 'file write', 'appendFileSync closeSync copyFileSync cpSync fsyncSync mkdirSync renameSync'],
  [fs, 'file write', 'rmSync unlinkSync writeFileSync writeSync'],
  [childProcess, 'program', 'execFileSync execSync spawnSync'],
  [childProcess, 'program start', 'spawn']
] as const

const KIND_OF: Record<string, string> = {}
for (const [, kind, names] of CALLS) {
  names.split(' ').forEach((name) => (KIND_OF[name] = kind))
}

/** What is written between two steps of the version is read whole or not at all. */
export const STEADY = `const steady = (version, read) => {
  for (let tries = 0; tries < 20; tries++) {
    const before = Atomics.load(version, 2)
    if (before % 2) continue
    const said = read()
    if (Atomics.load(version, 2) === before) return said
  }
}`

/** More than half of the app's memory, and over 100 MB, went within about a second. */
export const FALL = `const fallOf = (had, now) => had - now > 104857600 && now < had / 2`

/** For the log only: whether the window was minimised at that moment. */
export const windowState = (now: 'open' | 'minimised') => void (times[8] = now === 'open' ? 1 : 2)

/** Keeps the longest call out of the time since the last beat. */
function keep(name: string, arg: unknown, start: number) {
  try {
    const end = clock()
    const ms = end - start
    // No start: this call was not noted, so nothing is said of it.
    if (start && ms >= LONG && (ms > times[1] || times[2] < ticked)) {
      Atomics.add(call, 2, 1)
      try {
        times[3] = longest.write(`${KIND_OF[name]} ${safe(name, arg)}`.trim())
        times[1] = ms
        times[2] = end
      } finally {
        Atomics.add(call, 2, 1)
      }
    }
  } catch {
    /* Noting never changes a call: its result and its error go on as they are. */
  }
}

/** Programs of the system and of the app: any other name may be the person's own. */
const PROGRAMS = 'claude codex git node wsl powershell pwsh cmd sh bash sleep nvidia-smi'.split(' ')

/** A path's ending can be part of a name ("client.acme"): only these kinds are written. */
const KINDS = ['.json', '.jsonl', '.log', '.js', '.ts', '.md', '.png', '.exe']

/** The log takes no path or command: they can hold names and secrets. A file's kind or a program's name. */
export function safe(name: string, arg: unknown) {
  if (typeof arg !== 'string') {
    return ''
  }
  if (!name.startsWith('exec') && !name.startsWith('spawn')) {
    return KINDS.find((kind) => arg.toLowerCase().endsWith(kind)) ?? 'other'
  }
  // A whole command line: its first word that is no setting, without its folder.
  const words = name === 'execSync' ? arg.trim().split(/\s+/) : [arg]
  const program = words.find((w) => !w.includes('=')) ?? ''
  const base = program
    .split(/[\\/]/)
    .pop()!
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, '')
  return PROGRAMS.includes(base) ? base : 'other'
}

/** "at f (C:\\a b\\x.ts:1:2)" as "f (x.ts:1:2)": no folder goes into the log, it can hold names. */
export function bare(frame: string) {
  const line = frame.trim().replace(/^at /, '')
  const file = (path: string) => path.split(/[\\/]/).pop()
  const open = line.endsWith(')') ? line.indexOf(' (') : -1
  return open < 0 ? file(line) : `${line.slice(0, open)} (${file(line.slice(open + 2))}`
}

/** Who calls what, for the watching thread. It never throws: the call itself goes on untouched. */
function note(name: string, arg: unknown, below: (...args: never[]) => unknown) {
  try {
    const limit = Error.stackTraceLimit
    const by: { stack?: unknown } = {}
    try {
      Error.stackTraceLimit = 3
      Error.captureStackTrace(by, below)
    } finally {
      Error.stackTraceLimit = limit
    }
    // Some libraries make this something else than text while they read call sites.
    const stack = typeof by.stack === 'string' ? by.stack : ''
    const from = stack.split('\n').slice(1).map(bare).join(' < ')
    Atomics.add(call, 2, 1)
    try {
      call[0] = text.write(`${name} ${safe(name, arg)}\n${from}`)
      times[0] = clock()
      Atomics.store(call, 1, 1)
    } finally {
      Atomics.add(call, 2, 1)
    }
  } catch {
    /* This one call goes without a note. */
  }
}

/** Each of these calls notes itself and who made it; about 8 µs more per call. */
function noteCalls() {
  const undo: (() => void)[] = []
  let depth = 0
  for (const [from, , names] of CALLS) {
    const module = from as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of names.split(' ')) {
      const real = module[name]
      const noted = function noted(this: unknown, ...args: unknown[]) {
        const first = depth++ === 0
        try {
          if (first) {
            times[0] = 0
            note(name, args[0], noted)
          }
          return real.apply(this, args)
        } finally {
          if (--depth === 0) {
            Atomics.store(call, 1, 0)
            keep(name, args[0], times[0])
          }
        }
      }
      // realpathSync.native and the like stay reachable.
      module[name] = Object.assign(noted, real)
      undo.push(() => (module[name] = real))
    }
  }
  syncBuiltinESMExports()
  return () => {
    undo.forEach((f) => f())
    syncBuiltinESMExports()
  }
}

// Runs beside the main thread: a blocked thread cannot write about itself, so this thread writes
// the log file by itself (never through the main thread). It writes when a block starts, again
// while it lasts, and when it ends: a freeze that is ended from outside is still in the log.
// The main thread is paused through the inspector to read where it is; inside a native call the
// pause only lands when that call returns, so each line also names the last call out of JavaScript.
const WATCH = `
const { workerData: d } = require('node:worker_threads')
const { appendFileSync, closeSync, fsync, openSync } = require('node:fs')
const { Session } = require('node:inspector')
const { cpus, freemem } = require('node:os')
const beat = new BigInt64Array(d.beat)
const operation = new Int32Array(d.operation)
const clock = () => Number(process.hrtime.bigint()) / 1e6
d.text = Buffer.from(d.text.buffer)
d.longest = Buffer.from(d.longest.buffer)
d.made = Buffer.from(d.made.buffer)
${STEADY}
${FALL}
const session = new Session()
session.connectToMainThread()
let since = 0, cost, main = -1, where = '', now_in = '', pending = false, last = clock(), told = 0, owed = '', noted = 0, slept = 0, sleptAt = 0
const marks = [2000, 5000, 15000, 60000]
const gb = (bytes) => (bytes / 1073741824).toFixed(1) + ' GB'
function extra() {
  const [said, by] = (steady(d.call, () => d.text.subarray(0, d.call[0]).toString()) || '').split('\\n')
  const age = Math.round((Date.now() - d.ubuntu[1]) / 1000)
  const active = d.operations[Atomics.load(operation, 0)]
  return state() + (active ? ' | active operation: ' + active : '') + (said ? ' | last call out: ' + said.trim() + ' by ' + by +
      (Atomics.load(d.call, 1) ? ' (inside it now)' : ' (returned)') : '') +
    ' | free memory ' + gb(freemem()) + (d.ubuntu[1] ? ', Ubuntu ' + gb(d.ubuntu[0]) + ' ' + age + ' s ago' : '')
}
const s = (ms) => (ms / 1000).toFixed(1) + ' s'
// Was the app's memory out on the disk, or the computer full? Both are read in this thread and ask
// the main one nothing. "Before" is at most a second older than the standstill; a late watcher
// tells that not only the main thread stood still.
const mb = (bytes) => Math.round(bytes / 1048576) + ' MB'
const look = () => {
  const load = { busy: 0, all: 0 }
  for (const { times } of cpus()) {
    for (const [kind, ms] of Object.entries(times)) {
      load.all += ms
      load.busy += kind === 'idle' ? 0 : ms
    }
  }
  // Windows counts every page under one name and does not say which came from the drive.
  const { majorPageFault: major, minorPageFault: minor } = process.resourceUsage()
  return { at: clock(), load, ram: process.memoryUsage.rss(), pages: major + minor, fetched: major }
}
// One question to the drive while the main thread stands still: our own line, written through.
let drive = { asked: 0, ms: -1 }
const askDrive = () => {
  const one = (drive = { asked: clock(), ms: -1 })
  try {
    const file = openSync(d.log, 'r+')
    fsync(file, (error) => {
      if (!error) one.ms = clock() - one.asked
      else one.asked = 0
      try { closeSync(file) } catch {}
    })
  } catch { one.asked = 0 }
}
const driveSaid = () => !drive.asked ? 'drive not asked'
  : drive.ms >= 0 ? 'drive answered in ' + s(drive.ms) : 'drive has not answered for ' + s(clock() - drive.asked)
let before = look(), least = 0, late = 0
const state = () => {
  const now = look()
  const all = now.load.all - before.load.all
  return ' | own memory in RAM ' + mb(now.ram) + ' (before ' + mb(before.ram) + ', least ' + mb(Math.min(least, now.ram)) + ')' +
    ' | all processors ' + (all > 0 ? Math.round((100 * (now.load.busy - before.load.busy)) / all) + ' % busy' : 'not known') +
    ' | memory pages brought in ' + (now.pages - before.pages) + ', from the drive ' +
    (process.platform === 'win32' ? 'not known' : now.fetched - before.fetched) + ' | ' + driveSaid() +
    ' | watcher late by ' + s(late) + ' | window ' + (['not known', 'open', 'minimised'][d.times[8]])
}
// The longest noted call out within the standstill, also one that is still running.
const longestCall = (from, to) => steady(d.call, () => {
  const [start, ms, end, bytes] = d.times
  const within = (a, b) => Math.min(b, to) - Math.max(a, from)
  let best = end > from ? { ms: within(end - ms, end), name: d.longest.subarray(0, bytes).toString() } : { ms: 0 }
  if (Atomics.load(d.call, 1) && start && start < to && within(start, to) > Math.max(best.ms, 49)) {
    const [name, ext] = d.text.subarray(0, d.call[0]).toString().split('\\n')[0].split(' ')
    best = { ms: within(start, to), name: (d.kinds[name] + ' ' + ext).trim(), now: true }
  }
  return best
}) || { ms: 0 }
// Names a call only when it took half of the standstill; anything else is not known. The main
// thread's processor time can only be read once it beats again.
const spent = (to, over) => {
  const { user, system } = process.cpuUsage(cost)
  const best = longestCall(since, to)
  return ' | waited for: ' + (best.ms >= (to - since) / 2 ? best.name : 'not known') + ' | longest call out: ' +
    (best.name ? best.name + ' ' + s(best.ms) + (best.now ? ', still running' : '') : 'none over 0.05 s') +
    ' | processor ' + Math.round((user + system) / 1000) + ' ms' +
    (over && main >= 0 ? ' | main thread processor ' + Math.round(d.times[4] - main) + ' ms' : '')
}
// Asks where the main thread is now. In a native call the question waits, and is not asked twice.
const ask = () => {
  now_in = ''
  if (pending) return
  pending = true
  session.post('Debugger.enable', () => session.post('Debugger.pause'))
}
const frame = (f) => (f.functionName || '(anonymous)') + ' ' + f.url.split(/[\\\\/]/).pop() + ':' + (f.location.lineNumber + 1)
// A held file (a virus scanner) keeps the lines owed until the next try; nothing is dropped.
const write = (text) => {
  if (text) owed += new Date().toISOString() + ' ' + text + '\\n'
  try { appendFileSync(d.log, owed); owed = '' } catch {}
}
session.on('Debugger.paused', ({ params }) => {
  now_in = params.callFrames.slice(0, 6).map(frame).join(' < ')
  where ||= now_in
  pending = false
  session.post('Debugger.resume')
})
setInterval(() => {
  const now = clock(), seen = Number(Atomics.load(beat, 0))
  if (owed) write('')
  // This thread slept too: the whole computer paused, not the app.
  const asleep = now - last > d.limit
  if (since) {
    late = Math.max(late, now - last - 100)
    least = Math.min(least, process.memoryUsage.rss())
  } else if (now - seen < 2 * d.every && now - before.at >= 1000) {
    const had = before.ram
    before = look()
    // Somebody emptied it: Windows, or a program that "cleans" memory. The next use brings it back slowly.
    if (fallOf(had, before.ram)) {
      write('memory: own memory in RAM fell from ' + mb(had) + ' to ' + mb(before.ram) + extra())
    }
  }
  // Which of the two threads wakes first is chance: kept for the look that tells of it.
  if (asleep || now - sleptAt > 2000) {
    slept = Math.max(0, now - last - 100)
    sleptAt = now
  }
  last = now
  if (!since && now - seen < 2 * d.every) main = d.times[4]
  if (!since && !asleep && now - seen > d.limit) {
    since = seen
    late = 0
    least = before.ram
    cost = process.cpuUsage()
    where = ''
    told = 0
    drive = { asked: 0, ms: -1 }
    write('stall: main process blocked for ' + Math.round(now - seen) + ' ms so far, still blocked' + spent(now) + extra())
    askDrive()
    ask()
  } else if (since && now - seen >= d.limit) {
    const long = now - since
    const mark = told < marks.length ? marks[told] : marks[marks.length - 1] * (told - marks.length + 2)
    if (long >= mark) {
      told++
      const after = 'stall: main process still blocked after ' + Math.round(long / 1000) + ' s in '
      ask()
      // The answer comes within a moment when JavaScript runs; the line never waits longer.
      setTimeout(() => write(after + (now_in || 'work outside JavaScript') + spent(clock()) + extra()), 200)
    }
  } else if (since) {
    const ms = seen - since - d.every
    // Of this one: when this thread looks late, another one may have ended since.
    write('stall: main process blocked ' + Math.round(ms) + ' ms in ' + (where || 'work outside JavaScript') + spent(seen, true) +
      ' | made of: ' + (d.times[5] === since ? d.made.subarray(0, Atomics.load(d.size, 0)).toString() : 'not known') + extra())
    pending = false
    session.post('Debugger.disable')
    noted = since
    since = 0
  } else if (d.times[6] && d.times[6] !== noted) {
    // Over before this thread looked, or this one stood still as well: the main thread measured it.
    // A minute and more is a computer that slept.
    noted = d.times[6]
    late = slept
    drive = { asked: 0, ms: -1 }
    least = before.ram
    if (d.times[7] < 60000) {
      write('stall: main process blocked ' + Math.round(d.times[7]) + ' ms in a time its watcher ' +
        (slept > d.limit / 2 ? 'stood still too' : 'did not see') + ' | waited for: not known | made of: ' +
        (d.times[5] === noted ? d.made.subarray(0, Atomics.load(d.size, 0)).toString() : 'not known') + extra())
    }
  }
}, 100)
`

/** What the main thread did since the last call, in fixed words (job-marks.ts). */
type Jobs = { of: (total: number) => string; forget: () => void }
/** Writes every block of the main thread longer than `limit` ms into `log`: start, while it lasts, end. */
export function watchStalls(
  log: string,
  { limit = 1000, every = 100, jobs }: { limit?: number; every?: number; jobs?: Jobs } = {}
) {
  const beat = new BigInt64Array(new SharedArrayBuffer(8))
  ticked = clock()
  times[6] = 0
  const tick = () => {
    // Before the beat: who sees the beat also sees this.
    const used = process.threadCpuUsage?.()
    times[4] = used ? (used.user + used.system) / 1000 : -1
    const gone = clock() - ticked - every
    if (gone > limit / 2) {
      times[5] = ticked
      const worked = jobs?.of(gone) ?? 'not known'
      const named = completed.name
        ? ' | completed operation: ' + completed.name + ' ' + Math.round(completed.ms) + ' ms'
        : ''
      Atomics.store(size, 0, made.write(worked + named))
    } else {
      jobs?.forget()
    }
    if (gone > limit) {
      times[7] = gone
      times[6] = ticked
    }
    if (completed.name) completed = { name: '', ms: 0 }
    Atomics.store(beat, 0, BigInt((ticked = Math.round(clock()))))
  }
  tick()
  const restore = noteCalls()
  const timer = setInterval(tick, every)
  timer.unref()
  const worker = new Worker(WATCH, {
    eval: true,
    workerData: {
      beat: beat.buffer,
      operation: activeOperation.buffer,
      operations,
      log,
      limit,
      every,
      text,
      call,
      ubuntu,
      times,
      longest,
      made,
      size,
      kinds: KIND_OF
    }
  })
  worker.unref()
  worker.on('error', () => clearInterval(timer))
  return () => {
    restore()
    clearInterval(timer)
    void worker.terminate()
  }
}
