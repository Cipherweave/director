// Runs beside the main thread (start-aside.ts): starts programs, one after the other, and tells how
// each ended. On Windows a start waits for the disk and the virus scanner, for seconds on a busy
// computer. What a program says and hears never comes through here: its pipes lead to the main thread.
import { closeSync, openSync, writeSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { parentPort } from 'node:worker_threads'
import { spawnProcess } from '@director/process-host'
import { BEGUN, WAITS, type Said, type Wanted } from './start-aside'

const port = parentPort!
const say = (s: Said) => port.postMessage(s)

/** The program's end of a pipe, after the word that lets it in. Windows opens it like a file, elsewhere it is a socket. */
async function open(
  pipe: string,
  word: string
): Promise<{ end: number | Socket; close: () => void }> {
  if (process.platform === 'win32') {
    const fd = openSync(pipe, 'r+')
    try {
      writeSync(fd, word)
    } catch (error) {
      closeSync(fd)
      throw error
    }
    return { end: fd, close: () => closeSync(fd) }
  }
  // Never read here: what was typed before the start belongs to the program.
  const socket = connect({ path: pipe, allowHalfOpen: true }).pause()
  await new Promise<void>((done, failed) => socket.once('connect', done).once('error', failed))
  await new Promise((done) => socket.write(word, done))
  return { end: socket, close: () => void socket.destroy() }
}

async function start({ id, spec, pipes, word, turn }: Wanted) {
  if (Atomics.compareExchange(turn, 0, WAITS, BEGUN) !== WAITS) {
    return
  }
  const opened: Awaited<ReturnType<typeof open>>[] = []
  try {
    const stdio: (number | Socket | 'ignore')[] = []
    for (const pipe of pipes) {
      if (pipe) {
        opened.push(await open(pipe, word))
        stdio.push(opened.at(-1)!.end)
      } else {
        stdio.push('ignore')
      }
    }
    const from = performance.now()
    const child = spawnProcess({ ...spec, stdio: stdio as never })
    const ms = performance.now() - from
    child.once('error', (error) => say({ id, error: { ...error, message: error.message }, ms }))
    child.once('exit', (code, signal) => say({ id, exit: { code, signal } }))
    if (child.pid) {
      say({ id, pid: child.pid, ms })
    }
  } catch (error) {
    const e = error as NodeJS.ErrnoException
    say({ id, error: { message: e.message, code: e.code, errno: e.errno, syscall: e.syscall } })
  } finally {
    // The program has its own: with one of these left open its output would never end.
    opened.forEach((o) => o.close())
  }
}
let last = Promise.resolve()
port.on('message', (wanted: Wanted) => (last = last.then(() => start(wanted))))
