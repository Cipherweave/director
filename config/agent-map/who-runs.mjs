// Which run made something, and whether that run has ended. A process number alone is given out again.
import { execFileSync } from 'node:child_process'
import { readFileSync, readlinkSync } from 'node:fs'

/** When a program started, or undefined where that cannot be asked. */
function started(pid) {
  try {
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    }
    if (process.platform === 'darwin') {
      // ps prints the start in local time, so it is always asked for in UTC.
      const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
      const ask = ['-o', 'lstart=', '-p', String(pid)]
      return execFileSync('/bin/ps', ask, { encoding: 'utf8', env }).trim() || undefined
    }
  } catch {
    // It has ended, or cannot be seen.
  }
}

/** A sandbox can share the temporary folder and count its programs from 1 again. */
function space() {
  try {
    return process.platform === 'linux' ? readlinkSync('/proc/self/ns/pid') : undefined
  } catch {
    // Not to be told apart.
  }
}

export const self = () => ({ pid: process.pid, start: started(process.pid), space: space() })

/** True only when that run has surely ended. */
export function gone({ pid, start, space: where }) {
  if (where && where !== space()) {
    return false
  }
  try {
    process.kill(pid, 0)
  } catch (e) {
    return e.code === 'ESRCH'
  }
  const now = start && started(pid)
  return !!now && now !== start
}
