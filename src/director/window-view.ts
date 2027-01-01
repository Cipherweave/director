import { SETTLED_WAIT } from './settled'
import { waitStep } from './waits-for'
import { TURNS } from './window-changes'
import type { Chat, View } from './shared'

const shown = (view: View) =>
  view.board.nodes.find((n) => n.id === view.selected && !n.removed && !n.closing) ??
  view.board.nodes[0]
const copy = (n: Chat, open: boolean) => ({
  ...n,
  messages: open ? n.messages : [],
  waitStep: open ? undefined : waitStep(n),
  messagePreview: n.messages[0]?.text.slice(0, 54)
})
export function windowBoard(view: View) {
  const node = shown(view)
  return { ...view.board, nodes: view.board.nodes.map((n) => copy(n, n === node)) }
}

/**
 * Nearly every agent of a board in long use was put away, and nobody can do more with it than read
 * it; and a long chat has thousands of old messages. Copying and comparing all of them for each
 * picture held up the app, and brought back every page of memory that Windows had moved out, at
 * once. So an agent that was put away keeps the copy that was made of it, which never changes
 * (`kept`): the window has that one. Within `wait` after the last change each has had its turn and
 * got a new one, and so has each old message (window-changes.ts).
 */
export function windowBoards(later: () => void, wait = SETTLED_WAIT) {
  const copies = new WeakMap<Chat, { made: number; copy: Chat }>()
  const frozen = new WeakSet<object>()
  let turn = 0
  let left = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function start() {
    timer ??= setTimeout(() => {
      timer = undefined
      turn++
      if (--left > 0) {
        start()
      }
      later()
    }, wait / TURNS)
    timer.unref?.()
  }
  function put(n: Chat, at: number) {
    const had = copies.get(n)
    // The last turn in which this place in the list was due.
    if (had && had.made >= turn - ((((turn - at) % TURNS) + TURNS) % TURNS)) {
      return had.copy
    }
    const fresh = copy(n, false)
    copies.set(n, { made: turn, copy: fresh })
    frozen.add(fresh)
    return fresh
  }
  return {
    kept: (v: object) => frozen.has(v),
    turn: () => turn,
    /** Something may be new: all of them have their turn once more. */
    changed() {
      left = TURNS
      start()
    },
    board(view: View) {
      const node = shown(view)
      const nodes = view.board.nodes.map((n, at) => {
        if (n !== node && n.archived) {
          return put(n, at)
        }
        copies.delete(n)
        return copy(n, n === node)
      })
      return { ...view.board, nodes }
    }
  }
}
