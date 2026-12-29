import { isSettled } from './settled'
import { waitStep } from './waits-for'
import type { View } from './shared'

export function windowBoard(view: View) {
  const board = view.board
  const node =
    board.nodes.find((n) => n.id === view.selected && !n.removed && !n.closing) ?? board.nodes[0]
  return {
    ...board,
    nodes: board.nodes.map((n) =>
      // Most agents of a long used board are over and never had a chat of their own.
      isSettled(n) && !n.messages.length
        ? n
        : {
            ...n,
            messages: n === node ? n.messages : [],
            waitStep: n === node ? undefined : waitStep(n),
            messagePreview: n.messages[0]?.text.slice(0, 54)
          }
    )
  }
}
