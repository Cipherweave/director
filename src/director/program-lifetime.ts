import type { launchProgram } from './runtime'
import { startsStill } from './start-aside'

/** After this long without a program it counts as one that did not start. */
export const MAKING = 180_000

export function lifetime(
  child: ReturnType<typeof launchProgram>,
  stop: () => void,
  timeout: number
) {
  const finished = new Promise<boolean>((resolve) => {
    child.once('exit', (code) => resolve(code === 0))
    child.once('error', () => resolve(false))
  })
  const asked = Date.now()
  return {
    /** Its program is still being made: nobody can say yet that it does not answer. */
    unmade: () => startsStill(child) && Date.now() - asked < MAKING,
    stopped: async () => {
      stop()
      return Promise.race([
        finished.then(() => true),
        new Promise<false>((r) => {
          setTimeout(() => r(false), timeout).unref()
        })
      ])
    },
    finish: async () => {
      stop()
      return Promise.race([
        finished,
        new Promise<boolean>((r) => setTimeout(() => r(false), timeout))
      ])
    }
  }
}
