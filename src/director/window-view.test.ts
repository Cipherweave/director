import { expect, test } from 'vitest'
import { largeBoard } from './fixtures/board-speed'
import { windowBoard } from './window-view'
import type { View } from './shared'

test('the window keeps the complete open chat and only previews of the others', () => {
  const board = largeBoard()
  const view = { board } as View
  const projected = windowBoard(view)
  expect(projected.nodes[0].messages).toEqual(board.nodes[0].messages)
  expect(projected.nodes[0].messages).toHaveLength(4580)
  expect(projected.nodes.slice(1).every((n) => n.messages.length === 0)).toBe(true)
  expect(projected.nodes[1].messagePreview).toBe(board.nodes[1].messages[0].text.slice(0, 54))
  board.nodes[0].messages.push({ from: 'You', text: 'New generated message' })
  expect(windowBoard(view).nodes[0].messages.at(-1)?.text).toBe('New generated message')
  view.selected = board.nodes[1].id
  const switched = windowBoard(view)
  expect(switched.nodes[1].messages).toEqual(board.nodes[1].messages)
  expect(switched.nodes[0].messages).toEqual([])
  expect(board.nodes[0].messages).toHaveLength(4581)
})
