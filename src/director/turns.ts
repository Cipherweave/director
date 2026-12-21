// Commands that change the tabs run one after the other. One that waits too long for its turn says
// so instead of staying silent, never runs later by surprise, and the log names what it waited for.
export const WAIT = 8000
export function turns(log: (line: string) => void, wait = WAIT) {
  let queue = Promise.resolve<unknown>(undefined)
  let running = ''
  return <T>(name: string, run: () => Promise<T>, patient = true) => {
    const result = new Promise<T>((resolve, reject) => {
      let late = false
      const timer = patient
        ? undefined
        : setTimeout(() => {
            late = true
            log(`command ${name} gave up after ${wait} ms, waiting for ${running || 'the start'}`)
            reject(new Error('Director is still busy with the step before, please try again.'))
          }, wait)
      queue = queue.then(async () => {
        clearTimeout(timer)
        if (late) {
          return
        }
        running = name
        await run().then(resolve, reject)
        running = ''
      })
    })
    return result
  }
}
