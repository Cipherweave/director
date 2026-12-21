import type { launchProgram } from './runtime'

export function lifetime(
  child: ReturnType<typeof launchProgram>,
  stop: () => void,
  timeout: number
) {
  const finished = new Promise<boolean>((resolve) => {
    child.once('exit', (code) => resolve(code === 0))
    child.once('error', () => resolve(false))
  })
  return {
    watchStart(output: () => void, closed: () => void) {
      // Both the terminal and app server forward program output on stdout, host diagnostics on stderr.
      child.stdout.once('data', output)
      child.once('close', closed)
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
