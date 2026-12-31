// Which row an agent is on and which it is linked to. The window reads this too, so nothing here may
// come from the main program (window-code.test.ts).
import { boardIndex, readBoardFacts } from './board-index'
import { currentRow, isHelper, openItems, todo } from './item-state'
import type { Board, Chat } from './shared'

const linkedRows = (board: Board, n: Chat) =>
  (boardIndex(board).rowsByAgent.get(n.id) ?? []).filter((c) => c.given?.includes(n.id) && !todo(c))

export const item = (board: Board, n: Chat) =>
  readBoardFacts(board, () => {
    if (isHelper(n)) {
      const linked = linkedRows(board, n).filter((c) => c.state !== 'done')
      return (
        currentRow(board, n) ??
        linked.find((c) => c.id === n.workingItem) ??
        linked.toSorted((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0]
      )?.text
    }
    const list = openItems(board, n)
    return (
      list.find((c) => c.id === n.workingItem) ??
      list.find((c) => c.state === 'doing') ??
      list[0]
    )?.text
  })

export const linkedItems = (board: Board, n: Chat) =>
  linkedRows(board, n).map(({ id, text, state }) => ({ id, text, state }))
