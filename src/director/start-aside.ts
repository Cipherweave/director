// Starts programs on a thread of their own. Windows holds the thread that starts a program until the
// disk and the virus scanner let it go: on a busy computer that takes seconds, and the whole app stood
// still. Here the app goes on, and so does every other agent: only the new one is waited for.
import { EventEmitter } from 'node:events'
import { createServer, type Server, type Socket } from 'node:net'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Worker } from 'node:worker_threads'
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@director/process-host/process-spec'

type Spec = Pick<ProcessSpec, 'program' | 'args' | 'cwd' | 'env' | 'windowsVerbatimArguments'>
export type Wanted = {
  id: number
  spec: Spec
  pipes: (string | undefined)[]
  word: string
  /** Who comes first: the app calls it off, or the thread begins with it. */
  turn: Int32Array
}
export const WAITS = 0
export const CALLED_OFF = 1
export const BEGUN = 2
type Failure = { message: string; code?: string; errno?: number; syscall?: string }
export type Said =
  | { id: number; pid: number; ms: number }
  | { id: number; error: Failure; ms?: number }
  | { id: number; exit: { code: number | null; signal: NodeJS.Signals | null } }

const pipeName = () =>
  process.platform === 'win32'
    ? `\\\\.\\pipe\\director-${randomUUID()}`
    : join(tmpdir(), `d-${randomUUID().slice(0, 13)}`)

/**
 * One of the app's ends. Any program of this computer can look up its name and come first, so only
 * who says the word of this start (it goes to the side thread, never through a pipe or a file) is
 * let in. All others hear nothing and are sent away.
 */
function listen(name: string, word: string, met: (s: Socket) => void, failed: (e: Error) => void) {
  const guests = new Set<Socket>()
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    guests.add(socket)
    const leave = () => void (guests.delete(socket), socket.destroy())
    const hear = () => {
      const said: Buffer | null = socket.read(word.length)
      if (!said) {
        return
      }
      if (said.length !== word.length || !timingSafeEqual(said, Buffer.from(word))) {
        leave()
        return
      }
      socket.off('readable', hear).off('error', leave).off('end', leave)
      socket.allowHalfOpen = false
      guests.delete(socket)
      server.close()
      met(socket)
    }
    socket.on('error', leave).on('end', leave).on('readable', hear)
  })
  server.once('error', failed).once('close', () => guests.forEach((s) => s.destroy()))
  // Closing waits for guests to leave: they are sent away at once.
  const close = server.close.bind(server)
  server.close = (then) => {
    guests.forEach((s) => s.destroy())
    return close(then)
  }
  server.listen(name)
  return server
}

function runs(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** What the app holds of a program that is being started: a ChildProcess, its number comes with 'spawn'. */
class Started extends EventEmitter {
  pid?: number
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  connected = false
  readonly spawnfile: string
  readonly spawnargs: string[]
  readonly stdin: PassThrough | null = null
  readonly stdout: PassThrough | null = null
  readonly stderr: PassThrough | null = null
  readonly stdio: (PassThrough | null)[]
  readonly pipes: (string | undefined)[]
  readonly word = randomBytes(32).toString('hex')
  private readonly servers: Server[] = []
  private readonly held: (() => void)[] = []
  private readonly sockets: Socket[] = []
  turn = new Int32Array(new SharedArrayBuffer(4))
  private ended = false
  private over = false
  private wish?: NodeJS.Signals | number
  constructor(spec: Spec, piped: boolean[]) {
    super()
    this.spawnfile = spec.program
    this.spawnargs = [spec.program, ...(spec.args ?? [])]
    this.stdio = piped.map((p) => (p ? new PassThrough() : null))
    ;[this.stdin, this.stdout, this.stderr] = this.stdio
    this.pipes = piped.map((p) => (p ? pipeName() : undefined))
    this.pipes.forEach((name, i) => {
      if (name) {
        const met = (s: Socket) => (i ? this.hears(s, this.stdio[i]!) : this.speaks(s))
        this.servers.push(listen(name, this.word, met, (e) => this.failed(e)))
      }
    })
    for (const out of [this.stdout, this.stderr]) {
      out?.once('close', () => this.closes())
    }
  }
  /** Passed on once it runs: what was typed into one that is called off must not be done. */
  private whenRuns(socket: Socket, pass: () => void) {
    this.sockets.push(socket)
    if (this.pid || this.ended) {
      pass()
    } else {
      this.held.push(pass)
    }
  }
  private speaks(socket: Socket) {
    const input = this.stdin!
    // Nothing comes back on it, but only a stream that is read says when the other side is gone.
    socket.on('error', (e) => input.destroy(e))
    socket.once('close', () => {
      // Whoever still writes hears that nobody reads it.
      const nobody = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' })
      input
        .unpipe(socket)
        .on('data', () => input.destroy(nobody))
        .resume()
    })
    socket.resume()
    this.whenRuns(socket, () => {
      if (this.wish === undefined && !input.destroyed) {
        input.pipe(socket)
      } else {
        input.destroy()
        socket.destroy()
      }
    })
  }
  private hears(socket: Socket, out: PassThrough) {
    socket.on('error', () => out.end()).once('close', () => out.end())
    this.whenRuns(socket, () => void socket.pipe(out))
  }
  started(pid: number) {
    this.pid = pid
    if (this.ended) {
      // Given up long ago: nobody waits for it, and nobody would ever stop it.
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // It is gone already.
      }
      return
    }
    this.emit('spawn')
    this.held.splice(0).forEach((pass) => pass())
    if (this.wish !== undefined) {
      this.kill(this.wish)
    }
  }
  /** It never ran. */
  failed(why: Failure) {
    if (this.ended) {
      return
    }
    this.ended = true
    this.exitCode = why.errno ?? -1
    this.release()
    const error = Object.assign(new Error(why.message), why)
    if (this.listenerCount('error')) {
      this.emit('error', error)
    }
    this.closes()
  }
  exited(code: number | null, signal: NodeJS.Signals | null) {
    if (this.ended) {
      return
    }
    this.ended = true
    // Windows knows no signals: a program that was ended by us says only 1.
    const ours = process.platform === 'win32' && this.killed && !signal && code === 1
    this.exitCode = ours ? null : code
    this.signalCode = ours ? 'SIGTERM' : signal
    this.stdin?.destroy()
    this.emit('exit', this.exitCode, this.signalCode)
    this.held.splice(0).forEach((pass) => pass())
    // As Node does: output nobody reads must not keep it from closing.
    process.nextTick(() => {
      for (const out of [this.stdout, this.stderr]) {
        if (out && out.readableFlowing === null && !out.listenerCount('readable')) {
          out.resume()
        }
      }
    })
    this.closes()
  }
  /** Calls it off when its turn has not come; it never runs then. */
  withdraw() {
    if (this.ended || Atomics.compareExchange(this.turn, 0, WAITS, CALLED_OFF) !== WAITS) {
      return false
    }
    process.nextTick(() => {
      this.release()
      this.exited(null, 'SIGTERM')
    })
    return true
  }
  get waits() {
    return !this.pid && !this.ended
  }
  /** Nobody tells of its end any more: it is looked for. Its exit code stays unknown. */
  watchEnd() {
    const look = setInterval(() => {
      const quiet = this.sockets.every((s) => s.destroyed || s.readableEnded)
      // Elsewhere than on Windows one that ended keeps its number until its thread asks for it.
      if (this.ended || !runs(this.pid!) || (process.platform !== 'win32' && quiet)) {
        clearInterval(look)
        this.exited(null, this.killed ? 'SIGTERM' : null)
      }
    }, 250)
    look.unref()
  }
  /** Without the program there is nobody at the other end. */
  private release() {
    this.held.length = 0
    this.sockets.forEach((s) => s.destroy())
    this.servers.forEach((s) => s.listening && s.close())
    this.stdin?.destroy()
    for (const out of [this.stdout, this.stderr]) {
      out?.end()
      out?.resume()
    }
  }
  private closes() {
    if (!this.over && this.ended && [this.stdout, this.stderr].every((o) => !o || o.destroyed)) {
      this.over = true
      this.emit('close', this.exitCode, this.signalCode)
    }
  }
  kill(signal: NodeJS.Signals | number = 'SIGTERM') {
    if (this.ended) {
      return false
    }
    if (!this.pid) {
      if (signal !== 0 && !this.withdraw()) {
        this.wish = signal
      }
      return true
    }
    try {
      // The side thread holds the program until it has told its end: so long nobody else gets its number.
      process.kill(this.pid, signal)
      this.killed ||= signal !== 0
      return true
    } catch {
      return false
    }
  }
  ref() {}
  unref() {}
}

/** It was asked for, and Windows has not made it yet. */
export const startsStill = (child: object) => child instanceof Started && child.waits

/** So long a start may take before others no longer wait behind it, and before it counts as failed. */
const STUCK = 60_000
const LOST = 180_000
const LOOKS = 12

/** Calls `act` when a program has run for `ms`. The time it waits for its start does not count. */
export function patience(child: object, ms: number, act: () => void) {
  const waits = child instanceof Started && child.waits ? child : undefined
  // It may wait behind one that hangs, and is made after it: that is no fault of its own.
  let timer = setTimeout(act, waits ? ms + 2 * STUCK : ms)
  const runs = () => {
    clearTimeout(timer)
    timer = setTimeout(act, ms)
  }
  waits?.once('spawn', runs)
  return () => {
    waits?.off('spawn', runs)
    clearTimeout(timer)
  }
}

type One = { child: Started; spec: Spec; told?: boolean }
type Thread = { worker: Worker; live: Map<number, One> }
/** Each that hangs keeps its thread: more than these are not opened. */
const MOST = 4

/** The thread and what it runs. `slow` hears of each start how long it took. */
export function startAside(
  file: string,
  slow: (spec: Spec, ms: number) => void,
  stuckAfter = STUCK,
  lostAfter = LOST
) {
  let ids = 0
  /** It ended without one program started: this computer starts them on the main thread, as before. */
  let broken = false
  let worked = false
  let thread: Thread | undefined
  const all = new Set<Thread>()
  function forget(from: Thread, id: number) {
    from.live.delete(id)
    if (from !== thread && !from.live.size) {
      void from.worker.terminate()
    }
  }
  function heard(from: Thread, s: Said) {
    const one = from.live.get(s.id)
    if (!one) {
      return
    }
    one.told = true
    const { child, spec } = one
    if ('ms' in s && s.ms !== undefined) {
      slow(spec, s.ms)
    }
    worked = true
    if ('pid' in s) {
      child.started(s.pid)
      return
    }
    if ('error' in s) {
      child.failed(s.error)
    } else {
      child.exited(s.exit.code, s.exit.signal)
    }
    forget(from, s.id)
  }
  function open() {
    const made: Thread = { worker: new Worker(file), live: new Map() }
    all.add(made)
    made.worker.unref()
    made.worker.on('message', (s: Said) => heard(made, s))
    const gone = () => {
      if (!all.delete(made)) {
        return
      }
      if (thread === made) {
        thread = undefined
        broken = !worked
      }
      // Whoever runs goes on; whoever waited never started.
      for (const { child } of made.live.values()) {
        if (child.pid) {
          child.watchEnd()
        } else {
          child.failed({ message: `spawn ${child.spawnfile}: the starting thread ended` })
        }
      }
      made.live.clear()
    }
    made.worker.on('error', gone).on('exit', gone)
    return made
  }
  function hand(child: Started, spec: Spec) {
    const to = (thread ??= open())
    const id = ++ids
    const one: One = { child, spec }
    to.live.set(id, one)
    const { pipes, word, turn } = child
    to.worker.postMessage({ id, spec, pipes, word, turn } satisfies Wanted)
    // Only from its own turn on its time counts: before that it waits behind others. Looks are
    // counted, not the clock: a computer that slept, or an app that stood still, is no hung start.
    const every = stuckAfter / LOOKS
    let looks = 0
    const late = setInterval(() => {
      if (child.pid || one.told || !to.live.has(id)) {
        clearInterval(late)
      } else if (Atomics.load(turn, 0) === BEGUN) {
        looks++
        if (looks * every > lostAfter) {
          child.failed({
            message: `spawn ${spec.program}: Windows did not start it`,
            code: 'ETIMEDOUT'
          })
        }
        // Also after it failed: with no thread free those behind it wait until there is one.
        if (looks > LOOKS && to === thread) {
          stuck(to)
        }
      }
    }, every)
    late.unref()
    child.once('spawn', () => clearInterval(late))
    child.once('close', () => {
      // One given up in the middle of its start may still come: then its thread must hear of it.
      if (one.told || Atomics.load(turn, 0) !== BEGUN) {
        forget(to, id)
      }
    })
  }
  /** This start does not come back: those behind it go to a new thread. */
  function stuck(from: Thread) {
    if (all.size >= MOST) {
      return
    }
    thread = open()
    for (const [id, other] of from.live) {
      if (other.child.pid) {
        other.child.watchEnd()
      } else if (Atomics.compareExchange(other.child.turn, 0, WAITS, CALLED_OFF) === WAITS) {
        from.live.delete(id)
        other.child.turn = new Int32Array(new SharedArrayBuffer(4))
        hand(other.child, other.spec)
      }
    }
  }
  thread = open()
  return {
    /** Undefined: this kind of start is not for here. */
    start(spec: ProcessSpec): ChildProcess | undefined {
      const stdio = spec.stdio ?? 'pipe'
      const kinds = typeof stdio === 'string' ? [stdio, stdio, stdio] : (stdio ?? [])
      const known = kinds.length === 3 && kinds.every((k) => k === 'pipe' || k === 'ignore')
      if (broken || !known || spec.detached || spec.serialization) {
        return
      }
      const { program, args, cwd, env, windowsVerbatimArguments } = spec
      const plain = { program, args, cwd, env: env && { ...env }, windowsVerbatimArguments }
      const child = new Started(
        plain,
        kinds.map((k) => k === 'pipe')
      )
      hand(child, plain)
      return child as unknown as ChildProcess
    },
    count: () => ({
      threads: all.size,
      programs: [...all].reduce((n, t) => n + t.live.size, 0)
    }),
    end: () => Promise.all([...all].map((t) => t.worker.terminate()))
  }
}
