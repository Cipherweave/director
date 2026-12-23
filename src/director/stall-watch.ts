import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { Worker } from 'node:worker_threads'

// The last call out of JavaScript (file and program calls that wait), readable from the watching
// thread while the main thread sits inside it, where no pause can reach.
const text = Buffer.from(new SharedArrayBuffer(600))
const call = new Int32Array(new SharedArrayBuffer(8)) // [bytes of text, 1 while inside]
/** Free memory of Ubuntu and when it was read; only the main thread's readings know it. */
const ubuntu = new Float64Array(new SharedArrayBuffer(16))
export function noteMemory(free: number | undefined, at: number) {
  if (free != null) {
    ubuntu[0] = free
    ubuntu[1] = at
  }
}

const CALLS = [
  [fs, 'accessSync appendFileSync closeSync copyFileSync cpSync existsSync fsyncSync lstatSync'],
  [fs, 'mkdirSync openSync readdirSync readFileSync readSync realpathSync renameSync rmSync'],
  [fs, 'statSync unlinkSync writeFileSync writeSync'],
  [childProcess, 'execFileSync execSync spawnSync']
] as const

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
  return program
    .split(/[\\/]/)
    .pop()!
    .replace(/[^\w.-]/g, '')
    .slice(0, 40)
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
    call[0] = text.write(`${name} ${safe(name, arg)}\n${from}`)
    Atomics.store(call, 1, 1)
  } catch {
    /* This one call goes without a note. */
  }
}

/** Each of these calls notes itself and who made it; about 8 µs more per call. */
function noteCalls() {
  const undo: (() => void)[] = []
  let depth = 0
  for (const [from, names] of CALLS) {
    const module = from as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of names.split(' ')) {
      const real = module[name]
      const noted = function noted(this: unknown, ...args: unknown[]) {
        const first = depth++ === 0
        try {
          if (first) {
            note(name, args[0], noted)
          }
          return real.apply(this, args)
        } finally {
          if (--depth === 0) {
            Atomics.store(call, 1, 0)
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
const { appendFileSync } = require('node:fs')
const { Session } = require('node:inspector')
const { freemem } = require('node:os')
const beat = new BigInt64Array(d.beat)
d.text = Buffer.from(d.text.buffer)
const session = new Session()
session.connectToMainThread()
let since = 0, cost, where = '', now_in = '', pending = false, last = Date.now(), told = 0, owed = ''
const marks = [2000, 5000, 15000, 60000]
const gb = (bytes) => (bytes / 1073741824).toFixed(1) + ' GB'
function extra() {
  const [said, by] = d.text.subarray(0, d.call[0]).toString().split('\\n')
  const age = Math.round((Date.now() - d.ubuntu[1]) / 1000)
  return (said ? ' | last call out: ' + said.trim() + ' by ' + by +
      (Atomics.load(d.call, 1) ? ' (inside it now)' : ' (returned)') : '') +
    ' | free memory ' + gb(freemem()) + (d.ubuntu[1] ? ', Ubuntu ' + gb(d.ubuntu[0]) + ' ' + age + ' s ago' : '')
}
// Little processor time in a long block: it waited (for memory or a disk), it did not compute.
const use = () => ({ cpu: process.cpuUsage(), faults: process.resourceUsage().majorPageFault })
const spent = () => {
  const { user, system } = process.cpuUsage(cost.cpu)
  return ' | processor ' + Math.round((user + system) / 1000) + ' ms, page faults ' +
    (process.resourceUsage().majorPageFault - cost.faults)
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
  const now = Date.now(), seen = Number(Atomics.load(beat, 0))
  if (owed) write('')
  // This thread slept too: the whole computer paused, not the app.
  const asleep = now - last > d.limit
  last = now
  if (!since && !asleep && now - seen > d.limit) {
    since = seen
    cost = use()
    where = ''
    told = 0
    write('stall: main process blocked for ' + Math.round(now - seen) + ' ms so far, still blocked' + extra())
    ask()
  } else if (since && now - seen >= d.limit) {
    const long = now - since
    const mark = told < marks.length ? marks[told] : marks[marks.length - 1] * (told - marks.length + 2)
    if (long >= mark) {
      told++
      const after = 'stall: main process still blocked after ' + Math.round(long / 1000) + ' s in '
      ask()
      // The answer comes within a moment when JavaScript runs; the line never waits longer.
      setTimeout(() => write(after + (now_in || 'work outside JavaScript') + spent() + extra()), 200)
    }
  } else if (since) {
    const ms = seen - since - d.every
    write('stall: main process blocked ' + Math.round(ms) + ' ms in ' + (where || 'work outside JavaScript') + spent() + extra())
    pending = false
    session.post('Debugger.disable')
    since = 0
  }
}, 100)
`

/** Writes every block of the main thread longer than `limit` ms into `log`: start, while it lasts, end. */
export function watchStalls(log: string, { limit = 1000, every = 100 } = {}) {
  const beat = new BigInt64Array(new SharedArrayBuffer(8))
  const tick = () => Atomics.store(beat, 0, BigInt(Date.now()))
  tick()
  const restore = noteCalls()
  const timer = setInterval(tick, every)
  timer.unref()
  const worker = new Worker(WATCH, {
    eval: true,
    workerData: { beat: beat.buffer, log, limit, every, text, call, ubuntu }
  })
  worker.unref()
  worker.on('error', () => clearInterval(timer))
  return () => {
    restore()
    clearInterval(timer)
    void worker.terminate()
  }
}
