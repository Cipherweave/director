// Which finished items go out with which update: only a list, nothing is ticked from it.
import { sameName } from '../shared/agent-map/layers'
import type { flags } from './commands'
import type { Board } from './shared'

const NEXT = 'next'
const waiting = (board: Board, name: string) =>
  board.areas
    .flatMap((a) => a.checks)
    .filter((c) => c.ready && c.state !== 'done' && c.release && sameName(c.release, name))

/** The list of an update: `checklist --release NAME`. */
export function updates(board: Board, arg: ReturnType<typeof flags>) {
  const name = arg('release')
  if (arg('take', false) === NEXT) {
    for (const c of waiting(board, NEXT)) {
      c.release = name
      c.revision++
    }
  }
  return {
    name,
    items: waiting(board, name).map(({ id, text }) => ({ id, text })),
    noUpdateNamed: waiting(board, NEXT).map((c) => c.text)
  }
}
