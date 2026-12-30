import type { Command } from './shared'
import type { Event } from './provider'

/** Says each new state of a terminal once, with its reason in the signals log. */
export function screenReport(
  receive: (e: Event) => void,
  record: (reason: string) => void,
  closed: () => boolean
) {
  let state: Event['screenState']
  let last = ''
  let question: string | undefined
  return {
    state: () => state,
    report(next: NonNullable<Event['screenState']>, reason: string, asks?: string) {
      if (closed()) {
        return
      }
      const decision = `ready=${next === 'ready'}: ${reason}`
      if (next === 'waiting' || last !== decision) {
        record(decision)
        last = decision
      }
      if (state !== next || (asks && asks !== question)) {
        state = next
        question = asks
        receive({ screenState: next, ...(asks ? { asks } : {}) })
      }
    }
  }
}

/** The size a command gives a terminal, when it is one a terminal can have. */
export function newSize(c: Command): [number, number] | undefined {
  const size = [c.x, c.y]
  return c.action === 'size' && size.every((v) => v && Number.isInteger(v) && v > 0 && v <= 600)
    ? (size as [number, number])
    : undefined
}
