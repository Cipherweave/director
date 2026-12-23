import { expect, it } from 'vitest'
import { itemMark } from './item-state'
import type { Board } from './shared'

it('an item of the Director does not spin because the Director is busy talking', () => {
  const director = { id: 'd', name: 'Director', state: 'Working', line: 'Thinking' }
  const item = { id: 'i', text: 'Paint all garden doors', state: 'doing', assignee: 'd', revision: 1 }
  const area = { id: 'a', name: 'Director', manager: 'd', checks: [item] }
  const board = { nodes: [director], areas: [area], run: 'r' } as unknown as Board
  expect(itemMark(board, area as never, item as never)).toBe('started')
})

it('an idle manager that names an item as its work does not make it spin', () => {
  const director = { id: 'd', name: 'Director', state: 'Idle', line: 'Ready' }
  const m = {
    id: 'm',
    name: 'Director app',
    parent: 'd',
    kept: true,
    state: 'Idle',
    line: 'Ready',
    workingItem: 'i'
  }
  const item = {
    id: 'i',
    text: 'Garden list stays tidy',
    state: 'doing',
    assignee: 'm',
    revision: 1
  }
  const area = { id: 'a', name: 'Director app', manager: 'm', checks: [item] }
  const board = { nodes: [director, m], areas: [area], run: 'r' } as unknown as Board
  expect(itemMark(board, area as never, item as never)).toBe('started')
})
