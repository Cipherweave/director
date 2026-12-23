import { describe, expect, it } from 'vitest'
import { itemMark } from './item-state'
import { STOPPED } from '../shared/agent-map/layers'
import type { Board, Chat } from './shared'

const world = () => {
  const helper = {
    id: 'h',
    parent: 'm',
    state: 'Paused',
    cut: true,
    line: STOPPED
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

describe('an interrupted helper', () => {
  it('stops its item', () => {
    const { board, area, item } = world()
    expect(itemMark(board, area, item)).toBe('started')
  })

  it('keeps an item working when another assigned helper still works', () => {
    const { board, area, item } = world()
    board.nodes.push({ id: 'other', parent: 'm', state: 'Working' } as Chat)
    item.given.push('other')
    expect(itemMark(board, area, item)).toBe('doing')
  })

  it('keeps the item working when the stop was a restart or update, not a real stop', () => {
    const { board, area, item, helper } = world()
    helper.state = 'Working'
    helper.held = true
    helper.cut = undefined
    expect(itemMark(board, area, item)).toBe('doing')
    helper.held = undefined
    helper.line = ''
    expect(itemMark(board, area, item)).toBe('doing')
  })
})
