import { describe, expect, it } from 'vitest'
import { itemMark } from './item-state'
import { STOPPED } from '../shared/agent-map/layers'
import type { Board, Chat } from './shared'

const world = (reading: Chat['reading']) => {
  const helper = {
    id: 'h',
    parent: 'm',
    state: 'Paused',
    cut: true,
    line: STOPPED,
    reading
  } as Chat
  const area = {
    id: 'a',
    name: 'Library',
    manager: 'm',
    checks: [
      {
        id: 'i',
        text: 'Check the catalog',
        state: 'doing' as const,
        revision: 1,
        assignee: 'h',
        given: ['h']
      }
    ]
  }
  const board = { nodes: [helper], areas: [area] } as Board
  return { helper, area, board, item: area.checks[0] }
}

describe('an interrupted helper with an unread answer', () => {
  it.each(['waits', 'now'] as const)('stops its item even while reading is %s', (reading) => {
    const { board, area, item } = world(reading)
    expect(itemMark(board, area, item)).toBe('open')
  })

  it('keeps an item working when another assigned helper still works', () => {
    const { board, area, item } = world('waits')
    board.nodes.push({ id: 'other', parent: 'm', state: 'Working' } as Chat)
    item.given.push('other')
    expect(itemMark(board, area, item)).toBe('doing')
  })

  it('still reads the result of a helper that did not stop unexpectedly', () => {
    const { board, area, item, helper } = world('now')
    helper.state = 'Idle'
    helper.cut = undefined
    helper.line = ''
    expect(itemMark(board, area, item)).toBe('doing')
  })

  it('keeps the item working when the stop was a restart or update, not a real stop', () => {
    const { board, area, item, helper } = world('waits')
    helper.held = true
    helper.cut = undefined
    expect(itemMark(board, area, item)).toBe('doing')
    helper.held = undefined
    helper.line = ''
    expect(itemMark(board, area, item)).toBe('doing')
  })
})
