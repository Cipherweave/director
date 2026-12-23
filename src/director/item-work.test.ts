import { describe, expect, it } from 'vitest'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemMark, restoreItemWork } from './item-state'
import type { Board, Chat } from './shared'

function setup() {
  const manager = {
    id: 'manager',
    parent: 'root',
    depth: 1,
    kept: true,
    state: 'Working'
  } as Chat
  const board = {
    nodes: [manager],
    areas: [
      {
        id: 'area',
        manager: manager.id,
        checks: Array.from({ length: 15 }, (_, i) => ({
          id: `item${i}`,
          text: `Task ${i}`,
          state: 'doing',
          assignee: manager.id,
          updated: i,
          revision: 0
        }))
      }
    ]
  } as Board
  const area = board.areas[0]
  const active = () =>
    area.checks.filter((c) => itemMark(board, area, c) === 'doing').map((c) => c.id)
  return { manager, board, area, active }
}

describe('one current assignment survives turn boundaries', () => {
  it('migrates fifteen old doing items once and preserves the choice across saving', () => {
    const { manager, board, area, active } = setup()
    restoreItemWork(board)
    expect(active()).toEqual(['item14'])
    manager.state = 'Idle'
    // An idle manager keeps its item, but nobody works on it now: no spinner.
    expect(active()).toEqual([])
    area.checks[0].updated = 100
    const restored = JSON.parse(JSON.stringify(board)) as Board
    restoreItemWork(restored)
    expect(restored.nodes[0].workingItem).toBe('item14')
    for (const state of ['Working', 'Idle', 'Working', 'Idle'] as const) {
      manager.state = state
      expect(active()).toEqual(state === 'Working' ? ['item14'] : [])
    }
  })
  it('switches only on an item assignment and does not revive older items after handoff', () => {
    const { manager, board, active } = setup()
    restoreItemWork(board)
    checklist(board, manager, flags(['--doing', 'Task 3']))
    expect(active()).toEqual(['item3'])
    manager.state = 'Idle'
    board.nodes.push({ id: 'unrelated', parent: manager.id, state: 'Working' } as Chat)
    expect(active()).toEqual(['item3'])
    checklist(board, manager, flags(['--ready', 'Task 3', '--in', 'v2', '--proof', 'Test passed']))
    expect(active()).toEqual([])
    restoreItemWork(board)
    expect(active()).toEqual([])
  })
  it('stops for an actual interruption and resumes only the same assignment', () => {
    const { manager, board, active } = setup()
    restoreItemWork(board)
    for (const state of [
      'Paused',
      'Failed',
      'Connection lost',
      'Stopped',
      'Waiting for you'
    ] as const) {
      manager.state = state
      expect(active()).toEqual([])
    }
    manager.state = 'Working'
    expect(active()).toEqual(['item14'])
    manager.held = true
    expect(active()).toEqual([])
    manager.held = undefined
    manager.retired = true
    expect(active()).toEqual([])
  })
  it('does not invent a current assignment when old records have equal times', () => {
    const { board, area, active } = setup()
    area.checks.forEach((c) => {
      c.updated = 0
    })
    restoreItemWork(board)
    expect(active()).toEqual([])
  })
})
