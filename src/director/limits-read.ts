/** Asks Codex for its limits; its answer comes later, as a frame of its own. */
export function limitsReader(send: (frame: unknown) => void) {
  let answer: ((ok: boolean) => void) | undefined
  return {
    reply: (ok: boolean) => answer?.(ok),
    read: () =>
      new Promise<boolean>((resolve) => {
        const settle = (ok: boolean) => {
          clearTimeout(timer)
          answer = undefined
          resolve(ok)
        }
        const timer = setTimeout(() => settle(false), 12000)
        answer = settle
        send({ method: 'account/rateLimits/read', id: 0 })
      })
  }
}
