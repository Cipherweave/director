/**
 * Never sends the next one before the last one was taken, and then the newest state: a slow
 * receiver skips what lay in between instead of collecting it. `send` reads the state when it runs.
 */
export function oneAtATime(send: () => void) {
  let waits = false
  let newer = false
  function request() {
    if (waits) {
      newer = true
      return
    }
    send()
    waits = true
  }
  return {
    request,
    taken() {
      waits = false
      if (newer) {
        newer = false
        request()
      }
    }
  }
}
