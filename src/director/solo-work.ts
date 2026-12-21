import { sections } from './item-state'
import { queueNews } from './news'
import { untagged } from './quoted'
import type { Board, Chat } from './shared'

const INTERVAL = 20 * 60000
const worked = (n: Chat, now: number) =>
  (n.worked ?? 0) + (n.workingSince == null ? 0 : Math.max(0, now - n.workingSince))

/** Work time without a helper, across turns but never time spent idle or with the app closed. */
export function soloWork(board: Board, update: () => void) {
  const watches = new WeakMap<Chat, { start: number; told: number }>()
  return (now: number) => {
    const nodes = new Map(board.nodes.map((n) => [n.id, n]))
    const helped = new Set<string>()
    for (const c of board.nodes) {
      if (
        c.helper ||
        c.kept ||
        c.archived ||
        c.removed ||
        c.retired ||
        c.held ||
        ['Done', 'Failed', 'Stopped', 'Paused'].includes(c.state) ||
        c.task?.state === 'handed in'
      ) {
        continue
      }
      let parent = c.parent
      for (let depth = 0; parent && depth < 16; depth++) {
        helped.add(parent)
        parent = nodes.get(parent)?.parent ?? null
      }
    }
    for (const n of board.nodes) {
      if (!n.parent || !n.kept || n.archived || n.removed || n.held || helped.has(n.id)) {
        watches.delete(n)
        continue
      }
      const open = sections(board, n)
        .flatMap((a) => a.checks)
        .filter((c) => c.state !== 'done').length
      if (open < 2) {
        watches.delete(n)
        continue
      }
      if (n.state !== 'Working') {
        continue
      }
      const total = worked(n, now)
      const watch = watches.get(n) ?? { start: total, told: 0 }
      const elapsed = Math.max(0, total - watch.start)
      const period = Math.floor(elapsed / INTERVAL)
      watches.set(n, watch)
      if (period <= watch.told) {
        continue
      }
      watch.told = period
      const fact = `Alone ${Math.floor(elapsed / 60000)} min, ${open} open items. Start a helper now for each independent item: worker-start --item "words".`
      queueNews(n, fact)
      const director = board.nodes.find((c) => !c.parent && !c.removed && !c.archived)
      if (director) {
        queueNews(director, `${untagged(n.name)}: ${fact}`)
      }
      update()
    }
  }
}
