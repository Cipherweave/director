import { monitorEventLoopDelay } from 'node:perf_hooks'

const delay = monitorEventLoopDelay({ resolution: 20 })
delay.enable()
let until = 0

/** Give the app time to recover before admitting another automatic start. */
export function appBusy() {
  const now = Date.now()
  if (delay.max / 1e6 >= 500) {
    until = now + 10000
  }
  delay.reset()
  return now < until
}
