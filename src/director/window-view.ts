import type { View } from './shared'

export function windowBoard(view: View) {
  const board = view.board
  const node =
    board.nodes.find((n) => n.id === view.selected && !n.removed && !n.closing) ?? board.nodes[0]
  return {
    ...board,
    nodes: board.nodes.map((n) => ({
      ...n,
      messages: n === node ? n.messages : [],
      messagePreview: n.messages[0]?.text.slice(0, 54)
    }))
  }
}
