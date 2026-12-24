/**
 * Never sends the next one before the last one was taken, and then the newest state: a slow
 * receiver skips what lay in between instead of collecting it. `send` reads the state when it runs,
 * and says whether there was something to send: only then an answer comes.
 */
export function oneAtATime(send: () => boolean) {
  let waits = false
  let newer = false
  function request() {
    if (waits) {
      newer = true
      return
    }
    waits = send()
    // Only now: after a send that failed the newest state is still to go.
    newer = false
  }
  return {
    request,
    taken() {
      waits = false
      if (newer) {
        request()
      }
    }
  }
}
