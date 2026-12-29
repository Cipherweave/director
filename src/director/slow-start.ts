// Starting a program holds the whole app until the system has made it: normally some milliseconds, on
// an overloaded computer many seconds. Then the log says which program it was, and nothing else of it.
import { join } from 'node:path'
import { setProcessStarter } from '@director/process-host'
import { startAside } from './start-aside'
import { setSpawnObserver } from '@director/process-host/spawn-observer'
import { audit } from './signals'

const SLOW = 1000
/** An overload brings many of them, and must not fill the log. */
const APART = 10_000

/** The name alone: never its folder or what it was started with. */
const nameOf = (program: string) =>
  (program.split(/[\\/]/).at(-1) ?? '').replace(/[^\w.+-]/g, '?').slice(0, 40)

export function slowStarts(write: (line: string) => void, now = () => performance.now()) {
  let last = -Infinity
  let more = 0
  return (program: string, ms: number) => {
    if (!(ms > SLOW)) {
      return
    }
    if (now() - last < APART) {
      more++
      return
    }
    last = now()
    const others = more ? `, ${more} more slow ones since the last line` : ''
    more = 0
    write(`slow start: ${nameOf(program)} took ${Math.round(ms)} ms${others}`)
  }
}
export function watchStarts() {
  const seen = slowStarts(audit)
  setSpawnObserver((program, _args, ms) => seen(program, ms))
  // Only on Windows a start was seen to hold the app, and only there it asks the virus scanner.
  if (process.platform === 'win32') {
    const file = join(__dirname, 'start-aside-worker.cjs')
    setProcessStarter(startAside(file, (spec, ms) => seen(spec.program, ms)).start)
  }
}
