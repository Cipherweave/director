// Short calls into Ubuntu (git, the helper's ping and discover) run in one shell that stays open
// there, not in a new wsl.exe each. On Windows every wsl.exe brings conhost.exe and wslhost.exe,
// and the antivirus checks each of those launches: measured on a PC with helpers waiting, 97
// processes in 20 seconds and about three processor cores of Defender for them. The shell is the
// command loop Orca already uses for its own WSL probes (wsl-command-loop.ts): each command runs
// in its own session with stdin closed, and its output, error text and exit code come back framed.
// A loop that cannot start leaves the calls on their own wsl.exe, as before, and says so once.
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  startWslCommandLoop,
  WSL_COMMAND_LOOP_UNSUPPORTED_GUEST_EXITS,
  WSL_COMMAND_OUTPUT_LIMIT,
  wslCommandLoopMarker,
  type WslCommandLoop
} from '../main/wsl/execution/wsl-command-loop'

export type GuestResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  /** More than maxOutputBytes came: the answer is cut, so it reads as no answer. */
  outputTruncated: boolean
}

export type GuestRunOptions = { timeoutMs: number; maxOutputBytes?: number }

export type GuestRunner = {
  /** The command's result, or null when the caller must start its own wsl.exe. */
  run(command: string, options: GuestRunOptions): Promise<GuestResult | null>
  dispose(): void
}

export type GuestRunnerOptions = {
  /** Starts `wsl.exe --exec sh -c <loop script> <argv0> <marker>`. */
  spawnLoop: (marker: string) => ChildProcessWithoutNullStreams
  /** Shells that may run at once; a call beyond them waits for one to be free. */
  maxLoops?: number
  /**
   * A second shell starts only for a call that waited this long for a busy one. Director's git
   * calls come in bursts of short runs: one shell takes them in turn faster than wsl.exe starts.
   */
  growAfterMs?: number
  /** A shell beyond the first ends after this long without a call. */
  idleMs?: number
  /** The last shell ends after this long without a call: an unused Ubuntu may then stop. */
  lastIdleMs?: number
  readyTimeoutMs?: number
  /** After a shell that did not start, calls run on their own wsl.exe for this long. */
  retryMs?: number
  /** How long a call waits for a busy shell before it starts its own wsl.exe after all. */
  queueMs?: number
  log?: (line: string) => void
  now?: () => number
}

type Waiter = { take: (loop: WslCommandLoop | null) => void }

export function createGuestRunner(options: GuestRunnerOptions): GuestRunner {
  const maxLoops = options.maxLoops ?? 3
  const growAfterMs = options.growAfterMs ?? 500
  const idleMs = options.idleMs ?? 30_000
  const lastIdleMs = options.lastIdleMs ?? 10 * 60_000
  const readyTimeoutMs = options.readyTimeoutMs ?? 15_000
  const retryMs = options.retryMs ?? 60_000
  const queueMs = options.queueMs ?? 10_000
  const now = options.now ?? Date.now
  const log = options.log ?? ((line: string) => console.warn(line))
  const loops = new Set<WslCommandLoop>()
  const ready = new Set<WslCommandLoop>()
  const taken = new Set<WslCommandLoop>()
  const ended = new WeakSet<WslCommandLoop>()
  const idleTimers = new Map<WslCommandLoop, ReturnType<typeof setTimeout>>()
  const waiters: Waiter[] = []
  let starting = 0
  // A guest without mktemp/base64 never runs a loop: every call stays direct.
  let unavailable = false
  let retryAt = 0
  let told = false
  let disposed = false

  const fallBack = (why: string) => {
    if (!told) {
      told = true
      log(`[director] Ubuntu calls run one wsl.exe each: ${why}`)
    }
  }
  const retire = (loop: WslCommandLoop) => {
    clearTimeout(idleTimers.get(loop))
    idleTimers.delete(loop)
    loops.delete(loop)
    ready.delete(loop)
    taken.delete(loop)
    loop.end()
  }
  const idle = (loop: WslCommandLoop) =>
    !taken.has(loop) && ready.has(loop) && loop.alive && !ended.has(loop)
  // A free shell goes to the longest waiting call first; else it stays for the next one.
  const release = (loop: WslCommandLoop) => {
    taken.delete(loop)
    if (disposed || !loop.alive || ended.has(loop)) {
      retire(loop)
      return
    }
    const next = waiters.shift()
    if (next) {
      taken.add(loop)
      next.take(loop)
      return
    }
    rest(loop, false)
  }
  // An idle shell ends after idleMs, unless it is the last one left then: that one stays to
  // lastIdleMs. Decided when the time comes, not when it went idle: shells idling together each
  // saw the others alive, so all of them ended and the next burst started them all again.
  const rest = (loop: WslCommandLoop, last: boolean) => {
    const timer = setTimeout(
      () => {
        const alone = ![...loops].some((l) => l !== loop && l.alive && !ended.has(l))
        if (alone && !last) {
          rest(loop, true)
        } else {
          retire(loop)
        }
      },
      last ? Math.max(0, lastIdleMs - idleMs) : idleMs
    )
    timer.unref?.()
    idleTimers.set(loop, timer)
  }
  const failWaiters = () => {
    for (const waiter of waiters.splice(0)) {
      waiter.take(null)
    }
  }
  const start = () => {
    const marker = wslCommandLoopMarker()
    let loop: WslCommandLoop
    let child: ChildProcessWithoutNullStreams
    try {
      child = options.spawnLoop(marker)
      loop = startWslCommandLoop(child, marker)
    } catch (error) {
      retryAt = now() + retryMs
      fallBack(error instanceof Error ? error.message : String(error))
      failWaiters()
      return
    }
    loops.add(loop)
    taken.add(loop)
    // Its exit comes before its output closes: an idle shell that ended is no longer handed out.
    child.once('exit', () => {
      ended.add(loop)
      if (!taken.has(loop)) {
        retire(loop)
      }
    })
    starting += 1
    let settled = false
    const failed = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      starting -= 1
      retire(loop)
      loop.kill()
      const code =
        error instanceof Error && 'loopExitCode' in error ? error.loopExitCode : undefined
      if (typeof code === 'number' && WSL_COMMAND_LOOP_UNSUPPORTED_GUEST_EXITS.includes(code)) {
        unavailable = true
      } else if (!ready.size) {
        retryAt = now() + retryMs
      }
      fallBack(error instanceof Error ? error.message : String(error))
      if (!ready.size) {
        failWaiters()
      }
    }
    // Not waiting for the killed wsl.exe to close: a child of it can hold its output open.
    const timer = setTimeout(
      () => failed(new Error('The Ubuntu shell did not start in time')),
      readyTimeoutMs
    )
    timer.unref?.()
    loop.ready.then(() => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      starting -= 1
      ready.add(loop)
      retryAt = 0
      release(loop)
    }, failed)
  }
  const acquire = (): Promise<WslCommandLoop | null> => {
    for (const loop of loops) {
      if ((!loop.alive || ended.has(loop)) && !taken.has(loop)) {
        retire(loop)
      }
    }
    const free = [...loops].find(idle)
    if (free) {
      clearTimeout(idleTimers.get(free))
      idleTimers.delete(free)
      taken.add(free)
      return Promise.resolve(free)
    }
    return new Promise((resolve) => {
      let done = false
      const waiter: Waiter = {
        take(loop) {
          if (done) {
            if (loop) {
              release(loop)
            }
            return
          }
          done = true
          clearTimeout(timer)
          resolve(loop)
        }
      }
      const timer = setTimeout(() => {
        const at = waiters.indexOf(waiter)
        if (at !== -1) {
          waiters.splice(at, 1)
        }
        waiter.take(null)
      }, queueMs)
      timer.unref?.()
      waiters.push(waiter)
      if (loops.size === 0 && starting === 0) {
        start()
        return
      }
      // Busy shells: another only for a call still waiting after growAfterMs, one at a time,
      // and only once a shell proved the guest works.
      const grow = setTimeout(() => {
        if (!done && starting === 0 && ready.size > 0 && loops.size < maxLoops) {
          start()
        }
      }, growAfterMs)
      grow.unref?.()
    })
  }
  const execute = (loop: WslCommandLoop, command: string, run: GuestRunOptions) =>
    new Promise<GuestResult>((resolve) => {
      const max = run.maxOutputBytes ?? 32 * 1024 * 1024
      const out: Buffer[] = []
      const err: Buffer[] = []
      let outBytes = 0
      let errBytes = 0
      let truncated = false
      let timedOut = false
      let stopped = false
      let settled = false
      // The loop counts output as it comes and ends the shell past the cap, holding nothing more.
      const channel = loop.run(command, { maxOutputBytes: max })
      const timer = setTimeout(() => {
        // The command runs inside the shell: stopping it ends that shell, the next call starts one.
        // The answer does not wait for the killed wsl.exe to close.
        timedOut = true
        channel.close()
        finish(null)
      }, run.timeoutMs)
      timer.unref?.()
      channel.on('data', (chunk: Buffer) => {
        outBytes += chunk.length
        if (outBytes > max) {
          truncated = true
        } else {
          out.push(chunk)
        }
      })
      channel.stderr.on('data', (chunk: Buffer) => {
        errBytes += chunk.length
        if (errBytes > max) {
          truncated = true
        } else {
          err.push(chunk)
        }
      })
      const finish = (code: number | null) => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve({
          code: timedOut ? null : code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
          timedOut,
          outputTruncated: truncated
        })
        ;(timedOut || stopped ? retire : release)(loop)
      }
      channel.on('error', (error: Error) => {
        truncated ||= error.name === WSL_COMMAND_OUTPUT_LIMIT
        // Past the cap or failed: the loop ended that shell, which is never handed out again.
        stopped = true
        finish(null)
      })
      channel.on('close', (code: number | null) => finish(code))
    })

  const dispose = () => {
    disposed = true
    failWaiters()
    for (const loop of loops) {
      // A shell busy with a command is ended at once; an idle one gets EOF.
      ;(taken.has(loop) ? loop.kill : () => retire(loop))()
    }
  }

  return {
    async run(command, run) {
      if (disposed || unavailable || now() < retryAt) {
        return null
      }
      const loop = await acquire()
      if (!loop) {
        return null
      }
      if (!loop.alive || ended.has(loop) || loop.busy) {
        release(loop)
        return null
      }
      return execute(loop, command, run)
    },
    dispose
  }
}
