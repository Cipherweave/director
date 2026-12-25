import type { Chat } from './shared'

type Message = Chat['messages'][number]
/** What stands in one place of the chat: a message, or a run of steps from `at` on. */
type Place = { at: number; m: Message; steps?: Message[] }

/** About so many messages make one part: a few screens at most. */
const SIZE = 16

/**
 * Cuts a chat into parts the browser can leave out while they are out of sight. A part begins only
 * where the space above does not depend on what stands before it, and always at the same message:
 * neither new messages nor older ones put in front make other parts of the ones already there.
 */
export function inParts<T extends Place>(rows: T[]) {
  const parts: { id: number; rows: T[] }[] = []
  let started: number | undefined
  rows.forEach((row, i) => {
    const place = Math.floor(row.at / SIZE)
    if (!i || (place !== started && opens(row, rows[i - 1]))) {
      parts.push({ id: place, rows: [] })
      started = place
    }
    parts.at(-1)!.rows.push(row)
  })
  return parts
}
function opens({ m }: Place, before: Place) {
  const words = !before.steps && !before.m.speed && !before.m.note
  return words && !m.speed && !m.note
}

/** About how high a part is, until it was once on the screen. */
export function roughHeight(rows: Place[]) {
  let height = 0
  for (const { m, steps } of rows) {
    const lines = m.text.split('\n').reduce((n, line) => n + Math.ceil(line.length / 90), 0)
    height += steps ? 34 : 40 + 23 * lines
  }
  return height
}

type Idle = (act: (deadline: { timeRemaining(): number }) => void, options?: object) => unknown
const whenIdle: Idle = (act, options) =>
  typeof requestIdleCallback === 'function'
    ? requestIdleCallback(act, options)
    : setTimeout(() => act({ timeRemaining: () => 0 }), 1)
const waiting = new Set<() => void>()
let runs = false
function next() {
  runs = false
  // The newest first: that is where the person reads.
  const last = [...waiting].at(-1)
  if (last) {
    waiting.delete(last)
    last()
    run()
  }
}
function run() {
  if (!runs && waiting.size) {
    runs = true
    whenIdle(next, { timeout: 100 })
  }
}
/** Does it when nothing else is to do, one at a time, the last one asked for first. */
export function later(act: () => void) {
  waiting.add(act)
  run()
  return () => void waiting.delete(act)
}
