// Which finished items go out with which update. Nothing is ticked from it: once somebody says that
// the version is live, its rows are named to their managers, who look and tick (manager-finish.ts).
import { sameName } from '../shared/agent-map/layers'
import type { flags } from './commands'
import type { Board, Chat } from './shared'

const NEXT = 'next'
const waiting = (board: Board, name: string) =>
  board.areas
    .flatMap((a) => a.checks)
    .filter(
      (c) =>
        c.ready && c.state !== 'done' && !c.installedIn && c.release && sameName(c.release, name)
    )

/** The list of an update: `checklist --release NAME`. */
export function updates(board: Board, n: Chat, arg: ReturnType<typeof flags>) {
  const name = arg('release')
  if (arg('live', false) === 'yes') {
    if (n.depth >= 2) throw new Error('Your manager says when a version is live.')
    const live = waiting(board, name)
    for (const c of live) {
      c.installedIn = name
      c.revision++
    }
    return { name, live: live.map(({ id, text }) => ({ id, text })), items: [] }
  }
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
